// Driver for security tests.
//
// Reads env var `OP` to decide what to do. All scenarios write a sequence of
// single-line JSON events to stdout that the parent test parses.
//
// Supported OPs:
//   once            - real piped stdin, run prompt() once
//   twice           - real piped stdin, run prompt() twice sequentially
//   mock-error      - fake bare-tty; after prompt() starts, emit 'error' on the stream
//   mock-rawmode    - fake bare-tty + isTTY(true); emit Ctrl+C; trace setRawMode calls
//   mock-reentry    - fake bare-tty; after done() fires, emit another 'data' event
//
// Every scenario prints a final `{"event":"done"}` line before exiting so
// parents can always tell when output is complete.

const proc = require('bare-process')

const OP = proc.env.OP || 'once'

function say (obj) {
  // Write atomically via Buffer so the parent can reliably split on newlines.
  proc.stdout.write(JSON.stringify(obj) + '\n')
}

function finish () {
  say({ event: 'done' })
  // Flush and exit cleanly. Bare.exit ensures no leftover handles keep us alive.
  setImmediate(() => Bare.exit(0))
}

function toBytes (buf) {
  const out = new Array(buf.length)
  for (let i = 0; i < buf.length; i++) out[i] = buf[i]
  return out
}

async function runReal (times) {
  const prompt = require('../../')
  const sodium = require('sodium-native')

  for (let i = 0; i < times; i++) {
    try {
      const buf = await prompt()
      sodium.sodium_mprotect_readonly(buf)
      say({ event: 'resolve', index: i, length: buf.length, bytes: toBytes(buf) })
      sodium.sodium_mprotect_readwrite(buf)
      sodium.sodium_free(buf)
    } catch (err) {
      say({ event: 'reject', index: i, message: err.message })
    }
  }
  finish()
}

function installMockTTY ({ asTTY = false } = {}) {
  const tty = require('bare-tty')
  const EventEmitter = require('bare-events')

  const events = []

  class MockReadStream extends EventEmitter {
    constructor (fd) {
      super()
      this.fd = fd
      this._destroyed = false
      events.push({ event: 'ctor', fd })
      // expose for the fixture to drive
      installMockTTY._current = this
    }

    setRawMode (enabled) {
      events.push({ event: 'setRawMode', value: !!enabled })
      say({ event: 'setRawMode', value: !!enabled })
      return this
    }

    destroy (err) {
      if (this._destroyed) return
      this._destroyed = true
      events.push({ event: 'destroy', err: err ? err.message : null })
      say({ event: 'destroy', err: err ? err.message : null })
    }
  }

  tty.ReadStream = MockReadStream
  tty.isTTY = () => asTTY
  installMockTTY._events = events
  return { events, getStream: () => installMockTTY._current }
}

async function runMockError () {
  const { getStream } = installMockTTY({ asTTY: false })
  const prompt = require('../../')

  const p = prompt()
  // Wait a tick for prompt to attach listeners, then emit an error.
  setImmediate(() => {
    const s = getStream()
    if (!s) {
      say({ event: 'error-setup-failed' })
      finish()
      return
    }
    s.emit('error', new Error('simulated stream error'))
  })

  try {
    const buf = await p
    say({ event: 'resolve', length: buf.length })
  } catch (err) {
    say({ event: 'reject', message: err.message })
  }
  finish()
}

async function runMockRawmodeCtrlC () {
  const { getStream } = installMockTTY({ asTTY: true })
  const prompt = require('../../')

  const p = prompt()
  setImmediate(() => {
    const s = getStream()
    if (!s) { say({ event: 'error-setup-failed' }); finish(); return }
    // Simulate user typing "abc" then Ctrl+C.
    s.emit('data', Buffer.from([97, 98, 99, 3]))
  })

  try {
    const buf = await p
    say({ event: 'resolve', length: buf.length })
  } catch (err) {
    say({ event: 'reject', message: err.message })
  }
  finish()
}

async function runMockReentry () {
  const sodium = require('sodium-native')
  const { getStream } = installMockTTY({ asTTY: false })
  const prompt = require('../../')

  const p = prompt()

  // Attach the await handler synchronously before we emit anything.
  // Remember: the resolved buffer is mprotect_noaccess'd; we must unlock it
  // before reading any bytes, otherwise we trigger the guard page ourselves.
  const awaited = p.then(
    (buf) => {
      sodium.sodium_mprotect_readonly(buf)
      say({ event: 'resolve', length: buf.length, bytes: toBytes(buf) })
      sodium.sodium_mprotect_readwrite(buf)
      sodium.sodium_free(buf)
    },
    (err) => say({ event: 'reject', message: err.message })
  )

  // We schedule the emits across two setImmediate turns to make sure the first
  // emit's microtasks run before the second emit happens. The goal of the
  // second emit is to simulate a stray 'data' arriving after done() has
  // already cleaned up internal state. The hardened data handler must
  // no-op in that case; the unhardened code will throw a sync error from
  // sodium_mprotect_readwrite(null) which in real life (event fired from
  // native code) would crash the process with uncaughtException.

  setImmediate(() => {
    const s = getStream()
    if (!s) { say({ event: 'error-setup-failed' }); finish(); return }
    s.emit('data', Buffer.from([104, 105, 10])) // "hi\n" -> resolves

    setImmediate(() => {
      // This emit is the risky one. We don't wrap it so that if the handler
      // throws, the process crashes with a non-zero exit code and the parent
      // test can detect it.
      s.emit('data', Buffer.from([120, 121, 10]))
      say({ event: 'second-data-survived' })
      finish()
    })
  })

  await awaited
}

;(async () => {
  try {
    switch (OP) {
      case 'once': return await runReal(1)
      case 'twice': return await runReal(2)
      case 'mock-error': return await runMockError()
      case 'mock-rawmode': return await runMockRawmodeCtrlC()
      case 'mock-reentry': return await runMockReentry()
      default:
        say({ event: 'unknown-op', op: OP })
        finish()
    }
  } catch (err) {
    say({ event: 'fatal', message: err.message, stack: err.stack })
    finish()
  }
})()
