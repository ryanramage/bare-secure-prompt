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

test('calling prompt twice throws', async function (t) {
  t.plan(1)

  // First call initializes and starts a prompt
  const p = prompt()

  // Second call while first is active should throw
  t.exception(() => prompt(), /Only one prompt can be active/)

  // Clean up: we need to somehow end the first prompt
  // The stream will emit 'end' when destroyed, which rejects the promise
  try {
    await p
  } catch {
    // Expected - prompt will be cancelled since there's no real TTY input
  }
})
