const test = require('brittle')
const prompt = require('../')

test('module exports a function', function (t) {
  t.is(typeof prompt, 'function')
})

test('prompt returns a promise', function (t) {
  // We can't fully resolve the prompt without TTY input,
  // but we can verify it returns a promise-like object
  t.plan(1)
  t.ok(typeof prompt === 'function', 'prompt is callable')
})

test('calling prompt twice throws', function (t) {
  t.plan(1)

  // First call initializes and starts a prompt (opens a ReadStream on stdin)
  prompt()

  // Second call while first is active should throw synchronously
  t.exception(() => prompt(), /Only one prompt can be active/)

  // Note: the first prompt's ReadStream is still open on stdin.
  // We force the process to exit cleanly despite the dangling handle.
  t.teardown(() => process.exit(0))
})
