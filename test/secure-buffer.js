const test = require('brittle')
const sodium = require('sodium-native')

test('sodium_malloc returns a buffer', function (t) {
  const buf = sodium.sodium_malloc(256)
  t.ok(Buffer.isBuffer(buf), 'sodium_malloc returns a Buffer')
  t.is(buf.length, 256, 'buffer has correct length')
  sodium.sodium_free(buf)
})

test('secure buffer can be written to and read from', function (t) {
  const buf = sodium.sodium_malloc(64)
  buf[0] = 0x41
  buf[1] = 0x42
  buf[2] = 0x43
  t.is(buf[0], 0x41)
  t.is(buf[1], 0x42)
  t.is(buf[2], 0x43)
  sodium.sodium_free(buf)
})

test('sodium_memzero clears a buffer', function (t) {
  const buf = sodium.sodium_malloc(64)
  buf[0] = 0xff
  buf[1] = 0xfe
  buf[2] = 0xfd

  sodium.sodium_memzero(buf)

  t.is(buf[0], 0, 'byte 0 is zeroed')
  t.is(buf[1], 0, 'byte 1 is zeroed')
  t.is(buf[2], 0, 'byte 2 is zeroed')
  sodium.sodium_free(buf)
})

test('sodium_memzero works on regular buffers too', function (t) {
  const buf = Buffer.from('secret password')
  t.ok(buf.indexOf('secret') !== -1, 'buffer contains plaintext before wipe')

  sodium.sodium_memzero(buf)

  for (let i = 0; i < buf.length; i++) {
    t.is(buf[i], 0, 'byte ' + i + ' is zeroed')
  }
})

test('mprotect_noaccess then readwrite round-trip', function (t) {
  const buf = sodium.sodium_malloc(32)
  buf[0] = 0xab

  sodium.sodium_mprotect_noaccess(buf)
  // At this point reading buf[0] would crash the process

  sodium.sodium_mprotect_readwrite(buf)
  t.is(buf[0], 0xab, 'data preserved after noaccess -> readwrite cycle')

  sodium.sodium_free(buf)
})

test('mprotect_readonly allows reads', function (t) {
  const buf = sodium.sodium_malloc(32)
  buf[0] = 0xcd

  sodium.sodium_mprotect_readonly(buf)
  t.is(buf[0], 0xcd, 'can read from readonly buffer')

  // Restore to readwrite so we can free it
  sodium.sodium_mprotect_readwrite(buf)
  sodium.sodium_free(buf)
})

test('subarray of secure buffer preserves data after mprotect cycle', function (t) {
  const buf = sodium.sodium_malloc(128)

  // Simulate what prompt does: write some bytes, then lock, then unlock a subarray
  buf[0] = 0x48 // H
  buf[1] = 0x69 // i
  const end = 2

  sodium.sodium_mprotect_noaccess(buf)

  // Unlock and take a subarray (like prompt does on success)
  sodium.sodium_mprotect_readonly(buf)
  const result = buf.subarray(0, end)

  t.is(result.length, 2, 'subarray has correct length')
  t.is(result[0], 0x48, 'first byte preserved')
  t.is(result[1], 0x69, 'second byte preserved')

  sodium.sodium_mprotect_readwrite(buf)
  sodium.sodium_free(buf)
})
