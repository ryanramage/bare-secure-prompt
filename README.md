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
sodium.sodium_free(buffer)
```

Input is read in raw mode when stdin is a TTY, meaning characters are not echoed to the terminal. This makes it suitable for password and secret input.

The returned buffer is allocated with `sodium_malloc` and protected with `sodium_mprotect_noaccess` before being returned. The caller must explicitly unlock it with `sodium_mprotect_readonly` or `sodium_mprotect_readwrite` before reading or modifying the contents.

## API

#### `const buffer = await prompt()`

Prompts the user for input on stdin. Returns a `Buffer` backed by secure memory containing the user's input (without the trailing newline).

Only one prompt can be active at a time. The process will stay alive while a prompt is active and will not be held alive otherwise.

Rejects with an error if the prompt is cancelled (e.g. EOF / Ctrl+D).

## Security considerations

This module stores user input in `sodium_malloc`'d memory, which is:

- **mlock'd** — prevented from being swapped to disk
- **Guard-paged** — surrounded by inaccessible guard pages to detect buffer overflows
- **Zeroed on free** — securely wiped when `sodium_free` is called

**Difference from the Node.js [`secure-prompt`](https://github.com/holepunchto/secure-prompt):**

The Node.js version uses `net.Socket` with a custom `onread` option to read stdin data *directly* into a `sodium_malloc`'d buffer, meaning keystrokes never touch a normal heap-allocated `Buffer`.

In this Bare version, `bare-tty`'s `ReadStream` allocates its own internal read buffer and delivers data via `'data'` events. The data is then copied into the secure buffer and the source chunk is immediately zeroed with `sodium_memzero`. This means each keystroke briefly exists in a normal heap `Buffer` before being wiped. In practice the window is very small (microseconds), but it is a weaker guarantee than the Node.js version.

If `bare-tty` adds support for custom read buffers in the future, this module can be updated to eliminate that intermediate copy.

## License

Apache-2.0
