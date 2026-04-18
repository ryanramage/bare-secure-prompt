const test = require('brittle')
const prompt = require('../')

test('calling prompt twice throws', function (t) {
  t.plan(1)

  // First call initializes and starts a prompt (opens a ReadStream on stdin)
  prompt()

  // Second call while first is active should throw synchronously
  t.exception(() => prompt(), /Only one prompt can be active/)

  // Note: the first prompt's ReadStream is still open on stdin.
  // We force the process to exit cleanly despite the dangling handle.
  t.teardown(() => Bare.exit(0))
})
