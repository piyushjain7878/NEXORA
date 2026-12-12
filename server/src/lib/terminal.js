// Line input from an interactive terminal, with an optional hidden mode for passwords.
//
// The terminal is put in raw mode while a line is read, so the operating system does not echo
// keystrokes; this module echoes visible input itself and echoes nothing at all for hidden input
// (not even asterisks, so the length is not shown either). Raw mode also means Ctrl-C arrives as a
// character: it cancels the prompt instead of killing the process with the terminal left raw.
//
// Uses only Node built-ins. Input that arrives faster than it is read (a paste of several lines)
// is buffered for the next prompt rather than lost.

const ENTER = new Set(['\r', '\n']);
const CTRL_C = '\u0003';
const CTRL_D = '\u0004';
const CTRL_U = '\u0015';
const BACKSPACE = new Set(['\u007f', '\b']);
const ESCAPE = '\u001b';
const MAX_BUFFERED = 16_384;

export class TerminalRequiredError extends Error {
  constructor() {
    super('This command must be run in an interactive terminal');
    this.name = 'TerminalRequiredError';
  }
}

export class PromptCancelledError extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'PromptCancelledError';
  }
}

/**
 * @param {{ input: NodeJS.ReadStream, output: NodeJS.WritableStream }} streams
 *   input must be a TTY (it needs setRawMode)
 */
export function createTerminalReader({ input, output }) {
  if (!input?.isTTY || typeof input.setRawMode !== 'function') throw new TerminalRequiredError();

  /** Code points received and not yet consumed. */
  const buffer = [];
  let ended = false;
  let wake = null;

  const notify = () => {
    const resolve = wake;
    wake = null;
    resolve?.();
  };
  const onData = (chunk) => {
    for (const ch of String(chunk)) {
      if (buffer.length < MAX_BUFFERED) buffer.push(ch);
    }
    notify();
  };
  const onEnd = () => {
    ended = true;
    notify();
  };

  input.setEncoding('utf8');
  input.on('data', onData);
  input.on('end', onEnd);

  async function nextChar() {
    while (buffer.length === 0) {
      if (ended) return null;
      await new Promise((resolve) => {
        wake = resolve;
      });
    }
    return buffer.shift();
  }

  // Arrow keys and similar arrive as escape sequences (ESC [ ... final byte). Drop whatever of the
  // sequence has already arrived, so it never ends up inside an email or a password.
  function skipEscapeSequence() {
    const introducer = buffer[0];
    if (introducer !== '[' && introducer !== 'O') return;
    buffer.shift();
    while (buffer.length > 0) {
      const code = buffer.shift().codePointAt(0);
      if (introducer === 'O' || (code >= 0x40 && code <= 0x7e)) return;
    }
  }

  return {
    /**
     * Print `prompt` and read one line.
     * @param {string} prompt
     * @param {{ hidden?: boolean, maxLength?: number }} [options]
     *   hidden: echo nothing (for passwords); maxLength: extra characters are ignored
     * @returns {Promise<string>}
     * @throws {PromptCancelledError} on Ctrl-C, on Ctrl-D at an empty line, or at end of input
     */
    async readLine(prompt, { hidden = false, maxLength = 4096 } = {}) {
      output.write(prompt);
      const echo = (text) => {
        if (!hidden) output.write(text);
      };
      const chars = [];
      input.setRawMode(true);
      input.resume();
      try {
        for (;;) {
          const ch = await nextChar();
          if (ch === null || ch === CTRL_C || (ch === CTRL_D && chars.length === 0)) {
            throw new PromptCancelledError();
          }
          if (ENTER.has(ch)) {
            if (ch === '\r' && buffer[0] === '\n') buffer.shift();
            return chars.join('');
          }
          if (BACKSPACE.has(ch)) {
            if (chars.pop() !== undefined) echo('\b \b');
          } else if (ch === CTRL_U) {
            echo('\b \b'.repeat(chars.length));
            chars.length = 0;
          } else if (ch === ESCAPE) {
            skipEscapeSequence();
          } else if (ch.codePointAt(0) >= 0x20 && chars.length < maxLength) {
            chars.push(ch);
            echo(ch);
          }
          // Any other control character is ignored.
        }
      } finally {
        input.setRawMode(false);
        input.pause();
        output.write('\n');
      }
    },

    /** Stop listening and leave the terminal in normal mode. */
    close() {
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      input.setRawMode(false);
      input.pause();
    },
  };
}
