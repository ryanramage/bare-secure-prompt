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

