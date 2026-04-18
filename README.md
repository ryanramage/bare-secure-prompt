# bare-secure-prompt

Securely prompt stdio using secure buffers for the [Bare](https://github.com/holepunchto/bare) runtime.

```
npm install bare-secure-prompt
```

## Usage

``` js
const prompt = require('bare-secure-prompt')
const sodium = require('sodium-native')

const buffer = await prompt() // user input in a secure buffer

// buffer is protected by default (no access)
console.log(buffer) // will crash

sodium.sodium_mprotect_readonly(buffer)
console.log(buffer) // prints the buffer

// when done, free the secure memory
sodium.sodium_mprotect_readwrite(buffer)
sodium.sodium_free(buffer)
```

Input is read in raw mode when stdin is a TTY, meaning characters are not echoed to the terminal. This makes it suitable for password and secret input.

The returned buffer is allocated with `sodium_malloc` and protected with `sodium_mprotect_noaccess` before being returned. The caller must explicitly unlock it with `sodium_mprotect_readonly` or `sodium_mprotect_readwrite` before reading or modifying the contents.

## API

#### `const buffer = await prompt()`

Prompts the user for input on stdin. Returns a `Uint8Array` backed by secure memory containing the user's input (without the trailing newline).

Only one prompt can be active at a time. The process will stay alive while a prompt is active and will not be held alive otherwise.

The caller owns the returned buffer and is responsible for calling `sodium.sodium_free(buffer)` when done — **even if the buffer length is 0** (e.g. the user just pressed Enter). The backing allocation is always 4096 bytes regardless of input length.

### Errors

The promise rejects with one of the following errors:

| Error message | When |
|---|---|
| `Prompt overflow` | Input exceeded the 4096-byte buffer. No bytes are leaked to the caller. |
| `Prompt cancelled by user` | The user pressed Ctrl+C in raw mode. |
| `Prompt cancelled` | stdin reached EOF without a newline, or a non-Ctrl+C control byte was received (tab, arrow key escape, etc.). |
| *(propagated stream error)* | The underlying stdin stream emitted an `error` event. |

In every rejection path the secure buffer is zeroed and freed before the promise settles.

## Security considerations

This module stores user input in `sodium_malloc`'d memory, which is:

- **mlock'd** — prevented from being swapped to disk
- **Guard-paged** — surrounded by inaccessible guard pages to detect buffer overflows
- **Zeroed on free** — securely wiped when `sodium_free` is called. The module also explicitly `sodium_memzero`s the buffer before freeing on cancel paths, as defense in depth.

### Hardening

The `'data'` handler is wrapped in a `try/finally` that re-applies `mprotect_noaccess` even if an unexpected error occurs mid-read, so the buffer is never left unlocked on abnormal code paths. A `'error'` listener on the stream turns transport errors into a promise rejection instead of an uncaught exception. A guard at the top of the `'data'` handler ignores any `'data'` events that arrive after the prompt has already completed, avoiding a null-pointer crash in the teardown window.

If the process exits cleanly while a prompt is active, the module attempts to restore the terminal out of raw mode via a `process.on('exit', …)` listener. This is best-effort: a hard crash or `SIGKILL` can still leave the terminal in raw mode.

### Known limitations

- **Intermediate heap copy window.** `bare-tty`'s `ReadStream` allocates its own internal read buffer and delivers data via `'data'` events. The module copies data into the secure buffer and then calls `sodium_memzero` on the source chunk, but each keystroke briefly exists in a normal heap `Buffer` before being wiped. In practice the window is microseconds, but it is a weaker guarantee than the Node.js [`secure-prompt`](https://github.com/holepunchto/secure-prompt), which uses a `net.Socket` with a custom `onread` option to read directly into the secure buffer. If `bare-tty` adds support for custom read buffers in the future, this module can be updated to eliminate that intermediate copy.
- **UTF-8 aware backspace.** Backspace (`0x7f`) deletes a single byte, not a full UTF-8 codepoint. Backspacing over a multi-byte character may leave an invalid 1- or 2-byte tail in the buffer. For binary-safe password input this is fine; for displayed-text input the caller may want to validate UTF-8 before use.
- **Fixed 4096-byte buffer.** The input buffer is fixed at 4096 bytes. Input exceeding that size is rejected (with `Prompt overflow`) rather than silently truncated.

## License

Apache-2.0
