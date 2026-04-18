const { ReadStream, isTTY } = require('bare-tty')
const sodium = require('sodium-native')

const BUFFER_SIZE = 4096

// Byte values we care about.
const BYTE_BACKSPACE = 127
const BYTE_CTRL_C = 3
const BYTE_CR = 13
const BYTE_LF = 10

// Distinct reasons the prompt can terminate. We pass these to done() so the
// caller gets a consistent, specific error message.
const REASON_SUBMIT = 0       // Enter / newline hit, resolve with buffer
const REASON_CANCELLED = 1    // EOF or non-Ctrl+C cancel
const REASON_USER_CANCEL = 2  // Ctrl+C
const REASON_OVERFLOW = 3     // input exceeded BUFFER_SIZE
const REASON_STREAM_ERROR = 4 // 'error' event from the stream

let doPrompt = null

module.exports = function prompt () {
  if (doPrompt === null) doPrompt = init()
  return doPrompt()
}

function init () {
  const fd = 0
  const useRaw = isTTY(fd)

  let end = 0
  let stream = null
  let nextResolve = null
  let nextReject = null
  let userBuffer = null
  let exitListener = null

  return doPrompt

  function doPrompt () {
    if (userBuffer) throw new Error('Only one prompt can be active')

    return new Promise((resolve, reject) => {
      nextResolve = resolve
      nextReject = reject
      userBuffer = sodium.sodium_malloc(BUFFER_SIZE)
      end = 0

      stream = new ReadStream(fd)
      if (useRaw) stream.setRawMode(true)

      // Best-effort cleanup if the process exits while the prompt is active.
      // This is not a perfect defense against hard crashes, but it handles
      // normal exits, uncaught exceptions that propagate to process exit,
      // and other "the runtime is shutting down cleanly" paths.
      exitListener = () => {
        try { if (useRaw && stream) stream.setRawMode(false) } catch {}
      }
      if (typeof process !== 'undefined' && typeof process.on === 'function') {
        process.on('exit', exitListener)
      }

      stream.on('data', onData)
      stream.on('end', onEnd)
      stream.on('error', onError)
    })
  }

  function onData (chunk) {
    // Re-entry guard: if done() has already run for this prompt, a stray
    // 'data' event (e.g. one that was already queued before stream.destroy()
    // took effect) must be ignored. Without this the next line would
    // sodium_mprotect_readwrite(null) and crash the process.
    if (!userBuffer) return

    let reason = -1

    sodium.sodium_mprotect_readwrite(userBuffer)
    try {
      for (let i = 0; i < chunk.length; i++) {
        const b = chunk[i]

        if (b === BYTE_BACKSPACE) {
          // NOTE: operates on raw bytes. Backspacing over a multi-byte UTF-8
          // codepoint may leave a partial sequence in the buffer. Documented.
          end = Math.max(0, end - 1)
          continue
        }

        if (b >= 32) {
          if (end >= userBuffer.length) {
            // Overflow: refuse to silently truncate secrets. We zero what we
            // already captured and reject below. Uint8Array out-of-bounds
            // writes are silently dropped by the engine, so without this
            // guard the original code would hand the caller a truncated
            // password — the worst possible outcome for a secret.
            reason = REASON_OVERFLOW
            break
          }
          userBuffer[end++] = b
          continue
        }

        if (b === BYTE_CTRL_C) {
          reason = REASON_USER_CANCEL
          break
        }

        if (b === BYTE_CR || b === BYTE_LF) {
          reason = REASON_SUBMIT
          break
        }

        // Any other control byte (escape sequences, tab, Ctrl+D on a raw
        // TTY, etc.) is treated as a generic cancel.
        reason = REASON_CANCELLED
        break
      }

      // If we ran off the end of the chunk without hitting a terminator:
      //  - In raw mode (TTY): the user is still typing; wait for more data.
      //  - In non-raw mode (pipe): the chunk is the whole input, treat as submit.
      if (reason === -1 && !useRaw) reason = REASON_SUBMIT
    } finally {
      // Always re-protect the buffer, even if something above threw. This
      // prevents the buffer being left readable on abnormal code paths.
      sodium.sodium_mprotect_noaccess(userBuffer)
      // Zero the heap chunk immediately. This is the acknowledged small
      // window where keystrokes live in a non-secure Buffer — minimise it.
      sodium.sodium_memzero(chunk)
    }

    if (reason !== -1) done(reason)
  }

  function onEnd () {
    if (userBuffer) done(REASON_CANCELLED)
  }

  function onError (err) {
    if (userBuffer) done(REASON_STREAM_ERROR, err)
  }

  function done (reason, err) {
    // Tear down the stream first so no further events can fire against us.
    try {
      if (useRaw && stream) stream.setRawMode(false)
    } catch {}
    try { if (stream) stream.destroy() } catch {}
    stream = null

    if (exitListener && typeof process !== 'undefined' && typeof process.off === 'function') {
      try { process.off('exit', exitListener) } catch {}
    }
    exitListener = null

    const resolveFn = nextResolve
    const rejectFn = nextReject
    nextResolve = null
    nextReject = null

    if (reason === REASON_SUBMIT) {
      // Hand the caller a view over the captured bytes. The backing
      // allocation remains live; the caller is responsible for
      // sodium_free'ing it (even if length is 0).
      const result = userBuffer.subarray(0, end)
      end = 0
      userBuffer = null
      sodium.sodium_mprotect_noaccess(result)
      resolveFn(result)
      return
    }

    // All non-submit paths must zero and free the secure buffer. sodium_free
    // already zeros, but we also explicitly memzero first for defense in
    // depth, in case sodium_free behavior ever regresses.
    sodium.sodium_mprotect_readwrite(userBuffer)
    sodium.sodium_memzero(userBuffer)
    sodium.sodium_free(userBuffer)
    end = 0
    userBuffer = null

    switch (reason) {
      case REASON_OVERFLOW:
        rejectFn(new Error('Prompt overflow'))
        break
      case REASON_USER_CANCEL:
        rejectFn(new Error('Prompt cancelled by user'))
        break
      case REASON_STREAM_ERROR:
        rejectFn(err || new Error('Prompt stream error'))
        break
      case REASON_CANCELLED:
      default:
        rejectFn(new Error('Prompt cancelled'))
        break
    }
  }
}
