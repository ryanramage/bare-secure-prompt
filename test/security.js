const test = require('brittle')
const { spawn } = require('bare-subprocess')
const path = require('bare-path')
const proc = require('bare-process')

const RUNNER = path.join(__dirname, 'fixtures', 'prompt-runner.js')
const CWD = path.join(__dirname, '..')

const isWindows = proc.platform === 'win32'
const bareCmd = isWindows ? 'bare.exe' : 'bare'

// Helper: spawn the fixture and drive its stdin. Returns
// { exitCode, signalCode, events, stdout, stderr }.
//
// `stdin` may be:
//   - a string / Buffer: written once, then stdin is closed
//   - null / omitted: stdin is immediately closed
//   - an async function(writer, getEvents): given a writer { write, end }
//     and a getter for currently-received events, for interactive tests.
function runFixture (op, { stdin = null } = {}) {
  return new Promise((resolve) => {
    const child = spawn(bareCmd, [RUNNER], {
      cwd: CWD,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, OP: op }
    })

    let stdout = ''
    let stderr = ''
    const events = []
    const listeners = []

    function pushEvent (evt) {
      events.push(evt)
      for (const l of listeners) l(evt)
    }

    let lineBuf = ''
    child.stdout.on('data', (b) => {
      const s = b.toString()
      stdout += s
      lineBuf += s
      let nl
      while ((nl = lineBuf.indexOf('\n')) !== -1) {
        const line = lineBuf.slice(0, nl).trim()
        lineBuf = lineBuf.slice(nl + 1)
        if (!line) continue
        try { pushEvent(JSON.parse(line)) } catch { pushEvent({ event: 'parse-error', raw: line }) }
      }
    })
    child.stderr.on('data', (b) => { stderr += b.toString() })

    const writer = {
      write: (data) => child.stdin.write(data),
      end: () => child.stdin.end(),
      waitFor: (predicate) => new Promise((res) => {
        const found = events.find(predicate)
        if (found) return res(found)
        listeners.push(function onEvent (evt) {
          if (predicate(evt)) {
            listeners.splice(listeners.indexOf(onEvent), 1)
            res(evt)
          }
        })
      })
    }

    if (typeof stdin === 'function') {
      Promise.resolve(stdin(writer, () => events))
        .catch(() => {})
        .finally(() => { try { child.stdin.end() } catch {} })
    } else {
      if (stdin !== null) child.stdin.write(stdin)
      child.stdin.end()
    }

    child.on('exit', (code, signal) => {
      resolve({ exitCode: code, signalCode: signal, events, stdout, stderr })
    })
  })
}

// In bare, `process` is not a global, but bare-subprocess passes env from a real object.
// We need to grab bare-process's env for the env spread above.
globalThis.process = globalThis.process || { env: proc.env }

test('security: normal piped input resolves with exact bytes', async function (t) {
  const { exitCode, events, stderr } = await runFixture('once', { stdin: 'hunter2\n' })
  t.is(exitCode, 0, 'clean exit')
  t.is(stderr, '', 'no stderr')

  const resolve = events.find(e => e.event === 'resolve')
  t.ok(resolve, 'got resolve event')
  t.is(resolve.length, 7, 'resolved buffer is 7 bytes')
  t.alike(resolve.bytes, [104, 117, 110, 116, 101, 114, 50], 'bytes are "hunter2"')
})

test('security: empty Enter resolves with a zero-length buffer', async function (t) {
  const { exitCode, events } = await runFixture('once', { stdin: '\n' })
  t.is(exitCode, 0, 'clean exit')
  const resolve = events.find(e => e.event === 'resolve')
  t.ok(resolve, 'got resolve event')
  t.is(resolve.length, 0, 'buffer is empty')
})

test('security: overflow rejects with "Prompt overflow" and does not leak', async function (t) {
  // 5000 printable bytes > 4096 buffer. Current behavior silently truncates
  // to 4096 bytes (because Uint8Array OOB writes are no-ops) and resolves.
  // After hardening this must reject with a distinct overflow error.
  const big = 'a'.repeat(5000) + '\n'
  const { exitCode, events, stderr } = await runFixture('once', { stdin: big })

  t.is(exitCode, 0, 'child exits cleanly, no segfault')
  t.is(stderr, '', 'no stderr')

  const resolve = events.find(e => e.event === 'resolve')
  const reject = events.find(e => e.event === 'reject')

  t.absent(resolve, 'no resolve event (input must not be silently truncated)')
  t.ok(reject, 'got reject event')
  t.ok(/overflow/i.test(reject?.message || ''), 'reject message mentions overflow: ' + reject?.message)
})

test('security: Ctrl+C rejects with a distinct "cancelled by user" message', async function (t) {
  const { exitCode, events } = await runFixture('mock-rawmode')
  t.is(exitCode, 0, 'clean exit')

  const reject = events.find(e => e.event === 'reject')
  t.ok(reject, 'got reject event')
  t.ok(/cancelled by user/i.test(reject?.message || ''),
    'reject message indicates user cancellation: ' + reject?.message)
})

test('security: raw mode is restored when Ctrl+C cancels', async function (t) {
  const { exitCode, events } = await runFixture('mock-rawmode')
  t.is(exitCode, 0, 'clean exit')

  const rawModeCalls = events.filter(e => e.event === 'setRawMode').map(e => e.value)
  t.alike(rawModeCalls, [true, false], 'setRawMode was toggled on then off')
})

test('security: EOF with no data rejects', async function (t) {
  const { exitCode, events } = await runFixture('once', { stdin: '' })
  t.is(exitCode, 0, 'clean exit')
  const reject = events.find(e => e.event === 'reject')
  t.ok(reject, 'got reject event')
  t.ok(/cancelled/i.test(reject?.message || ''), 'reject message mentions cancellation')
})

test('security: escape sequence cancels and does not resolve partial input', async function (t) {
  // "abc" + ESC + "[A" + "\n". The escape byte 0x1b is < 32, should cancel.
  const input = 'abc\x1b[A\n'
  const { exitCode, events } = await runFixture('once', { stdin: input })
  t.is(exitCode, 0, 'clean exit')
  const resolve = events.find(e => e.event === 'resolve')
  const reject = events.find(e => e.event === 'reject')
  t.absent(resolve, 'no resolve event (partial input must not be returned)')
  t.ok(reject, 'got reject event')
})

test('security: two prompts in sequence both resolve', async function (t) {
  // We write input for the second prompt only after the first has resolved.
  // Otherwise the single 'data' chunk containing both lines would only feed
  // the first prompt (the rest of the chunk is dropped by design).
  const { exitCode, events, stderr } = await runFixture('twice', {
    stdin: async (writer) => {
      writer.write('first\n')
      await writer.waitFor(e => e.event === 'resolve' && e.index === 0)
      writer.write('second\n')
    }
  })
  t.is(exitCode, 0, 'clean exit')
  t.is(stderr, '', 'no stderr')

  const resolves = events.filter(e => e.event === 'resolve')
  t.is(resolves.length, 2, 'two resolves')
  t.alike(resolves[0]?.bytes, [102, 105, 114, 115, 116], 'first is "first"')
  t.alike(resolves[1]?.bytes, [115, 101, 99, 111, 110, 100], 'second is "second"')
})

test('security: stream error rejects the prompt instead of crashing', async function (t) {
  const { exitCode, events, stderr } = await runFixture('mock-error')

  t.is(exitCode, 0, 'child exits cleanly (error was caught)')

  const reject = events.find(e => e.event === 'reject')
  t.ok(reject, 'got reject event')
  t.ok(/simulated stream error/.test(reject?.message || ''),
    'reject propagates the stream error: ' + reject?.message)

  // Unhandled error path leaves an uncaught error on stderr. After hardening,
  // stderr should be empty.
  t.is(stderr, '', 'no uncaught error on stderr')
})

test('security: stray data after done() is ignored', async function (t) {
  const { exitCode, events, stderr, signalCode } = await runFixture('mock-reentry')

  t.is(exitCode, 0, 'child does not crash on second data emit')
  t.absent(signalCode, 'child was not killed by a signal')

  const resolve = events.find(e => e.event === 'resolve')
  t.ok(resolve, 'first prompt resolved')
  t.alike(resolve?.bytes, [104, 105], 'first prompt got "hi"')

  t.ok(events.some(e => e.event === 'second-data-survived'),
    'second data emit did not throw')

  t.is(stderr, '', 'no errors on stderr')
})
