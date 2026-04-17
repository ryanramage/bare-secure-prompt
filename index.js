const { ReadStream, isTTY } = require('bare-tty')
const sodium = require('sodium-native')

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

  return doPrompt

  function doPrompt () {
    if (userBuffer) throw new Error('Only one prompt can be active')

    return new Promise((resolve, reject) => {
      nextResolve = resolve
      nextReject = reject
      userBuffer = sodium.sodium_malloc(4096)
      end = 0

      stream = new ReadStream(fd)
      if (useRaw) stream.setRawMode(true)

      stream.on('data', function (chunk) {
        sodium.sodium_mprotect_readwrite(userBuffer)

        let eof = !useRaw
        let eol = !useRaw

        for (let i = 0; i < chunk.length; i++) {
          const b = chunk[i]
          if (b === 127) {
            end = Math.max(0, end - 1)
            continue
          }

          if (b >= 32) {
            userBuffer[end++] = b
            continue
          }

          eol = (b === 13 || b === 10)
          eof = true
          break
        }

        sodium.sodium_mprotect_noaccess(userBuffer)
        sodium.sodium_memzero(chunk)

        if (eof) done(eol)
      })

      stream.on('end', function () {
        if (userBuffer) done(false)
      })
    })
  }

  function done (success) {
    if (useRaw) stream.setRawMode(false)
    stream.destroy()
    stream = null

    if (!success) {
      sodium.sodium_mprotect_readwrite(userBuffer)
      sodium.sodium_free(userBuffer)
    }

    const result = success ? userBuffer.subarray(0, end) : null

    end = 0
    userBuffer = null

    if (result) {
      sodium.sodium_mprotect_noaccess(result)
      nextResolve(result)
    } else {
      nextReject(new Error('Prompt cancelled'))
    }

    nextResolve = null
    nextReject = null
  }
}
