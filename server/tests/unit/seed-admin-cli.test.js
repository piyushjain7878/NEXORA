// Developer tests for the terminal reader and the seed:admin prompt flow, driven through fake
// terminal streams. No real terminal and no database. (Not independent QA.)
import { jest } from '@jest/globals';
import { PassThrough, Writable } from 'node:stream';
import {
  createTerminalReader,
  PromptCancelledError,
  TerminalRequiredError,
} from '../../src/lib/terminal.js';
import { AdminBootstrapError } from '../../src/modules/auth/admin-bootstrap.js';
import { EXIT, runSeedAdmin } from '../../src/modules/auth/seed-admin-cli.js';

function fakeTerminal({ tty = true } = {}) {
  const input = new PassThrough();
  input.isTTY = tty;
  input.rawModes = [];
  input.setRawMode = (on) => {
    input.isRaw = on;
    input.rawModes.push(on);
    return input;
  };
  let written = '';
  const output = new Writable({
    write(chunk, _encoding, callback) {
      written += String(chunk);
      callback();
    },
  });
  return { input, output, written: () => written };
}

describe('createTerminalReader', () => {
  it('refuses a stream that is not an interactive terminal', () => {
    const { input, output } = fakeTerminal({ tty: false });
    expect(() => createTerminalReader({ input, output })).toThrow(TerminalRequiredError);
  });

  it('echoes visible input and turns raw mode on only while reading', async () => {
    const t = fakeTerminal();
    const reader = createTerminalReader(t);
    t.input.write('alice@example.com\r');
    await expect(reader.readLine('Email: ')).resolves.toBe('alice@example.com');
    expect(t.written()).toBe('Email: alice@example.com\n');
    expect(t.input.rawModes).toEqual([true, false]);
    reader.close();
  });

  it('echoes nothing at all for hidden input, not even its length', async () => {
    const t = fakeTerminal();
    const reader = createTerminalReader(t);
    t.input.write('Velvet harbour lantern 2731\r');
    await expect(reader.readLine('Password: ', { hidden: true })).resolves.toBe(
      'Velvet harbour lantern 2731',
    );
    expect(t.written()).toBe('Password: \n');
    reader.close();
  });

  it('keeps input typed ahead (a paste of several lines) for the next prompt', async () => {
    const t = fakeTerminal();
    const reader = createTerminalReader(t);
    t.input.write('one\r\ntwo\rthree\n');
    expect(await reader.readLine('> ')).toBe('one');
    expect(await reader.readLine('> ')).toBe('two');
    expect(await reader.readLine('> ', { hidden: true })).toBe('three');
    reader.close();
  });

  it.each([
    ['backspace', 'abx\u007fc\r', 'abc'],
    ['ctrl-h', 'abx\bc\r', 'abc'],
    ['ctrl-u clears the line', 'wrong\u0015right\r', 'right'],
    ['arrow keys are dropped', 'a\u001b[Ab\u001b[1;5Cc\r', 'abc'],
    ['application-mode keys are dropped', 'a\u001bOAb\r', 'ab'],
    ['other control characters are ignored', 'a\u0001b\tc\u0004\r', 'abc'],
    ['unicode is kept whole', 'pässwörd 🙂 ｆｕｌｌ\r', 'pässwörd 🙂 ｆｕｌｌ'],
  ])('handles %s', async (_label, typed, expected) => {
    const t = fakeTerminal();
    const reader = createTerminalReader(t);
    t.input.write(typed);
    expect(await reader.readLine('> ', { hidden: true })).toBe(expected);
    reader.close();
  });

  it('ignores characters beyond maxLength', async () => {
    const t = fakeTerminal();
    const reader = createTerminalReader(t);
    t.input.write('abcdef\r');
    expect(await reader.readLine('> ', { maxLength: 3 })).toBe('abc');
    reader.close();
  });

  it.each([
    ['ctrl-c', 'secr\u0003'],
    ['ctrl-d on an empty line', '\u0004'],
  ])('cancels on %s and leaves the terminal in normal mode', async (_label, typed) => {
    const t = fakeTerminal();
    const reader = createTerminalReader(t);
    t.input.write(typed);
    await expect(reader.readLine('> ', { hidden: true })).rejects.toThrow(PromptCancelledError);
    expect(t.input.rawModes.at(-1)).toBe(false);
    reader.close();
  });

  it('cancels when the input ends', async () => {
    const t = fakeTerminal();
    const reader = createTerminalReader(t);
    t.input.end('half');
    await expect(reader.readLine('> ')).rejects.toThrow(PromptCancelledError);
    reader.close();
  });
});

describe('runSeedAdmin', () => {
  const EMAIL = 'root.admin@example.com';
  const NAME = 'Root Admin';
  const PASSWORD = 'Velvet harbour lantern 2731';

  function setup({ typed, bootstrapped = false, bootstrap } = {}) {
    const t = fakeTerminal();
    if (typed !== undefined) t.input.write(typed);
    const deps = {
      input: t.input,
      output: t.output,
      databaseName: 'nexora_dev',
      isBootstrapped: jest.fn(async () => bootstrapped),
      bootstrap: jest.fn(bootstrap ?? (async () => ({ userId: 'abc123' }))),
    };
    return { t, deps };
  }

  const lines = (...values) => values.map((v) => `${v}\r`).join('');

  it('creates the administrator after a matching confirmation and an explicit yes', async () => {
    const { t, deps } = setup({ typed: lines(EMAIL, NAME, PASSWORD, PASSWORD, 'yes') });
    await expect(runSeedAdmin(deps)).resolves.toBe(EXIT.OK);
    expect(deps.bootstrap).toHaveBeenCalledTimes(1);
    expect(deps.bootstrap).toHaveBeenCalledWith({
      email: EMAIL,
      fullName: NAME,
      password: PASSWORD,
    });
    expect(t.written()).toContain('Database: nexora_dev');
    expect(t.written()).toContain('Administrator created (user id abc123)');
    expect(t.written()).not.toContain(PASSWORD);
    expect(t.input.rawModes.at(-1)).toBe(false);
  });

  it('refuses before asking for anything when an administrator already exists', async () => {
    const { t, deps } = setup({ bootstrapped: true });
    await expect(runSeedAdmin(deps)).resolves.toBe(EXIT.REFUSED);
    expect(t.written()).toContain('already been bootstrapped');
    expect(t.written()).not.toContain('Email:');
    expect(t.input.rawModes).toEqual([]);
    expect(deps.bootstrap).not.toHaveBeenCalled();
  });

  it('refuses when the two passwords differ, without printing either', async () => {
    const other = 'Velvet harbour lantern 2732';
    const { t, deps } = setup({ typed: lines(EMAIL, NAME, PASSWORD, other, 'yes') });
    await expect(runSeedAdmin(deps)).resolves.toBe(EXIT.REFUSED);
    expect(t.written()).toContain('do not match');
    expect(t.written()).not.toContain(PASSWORD);
    expect(t.written()).not.toContain(other);
    expect(deps.bootstrap).not.toHaveBeenCalled();
  });

  it.each([
    ['a common password', EMAIL, NAME, 'Passwordpassword', 'too common'],
    ['a short password', EMAIL, NAME, 'short pass', 'at least 15'],
    ['the service name', EMAIL, NAME, 'my nexora admin password', 'name of this service'],
    ['the email local part', EMAIL, NAME, 'xx root.admin xx 2731', 'email name'],
    ['an invalid email', 'not-an-email', NAME, PASSWORD, 'valid email'],
    ['an empty name', EMAIL, '   ', PASSWORD, 'Full name is required'],
  ])('reports %s before asking for the confirmation', async (_l, email, name, pw, message) => {
    const { t, deps } = setup({ typed: lines(email, name, pw) });
    await expect(runSeedAdmin(deps)).resolves.toBe(EXIT.REFUSED);
    expect(t.written()).toContain(message);
    expect(t.written()).not.toContain('Repeat password');
    expect(deps.bootstrap).not.toHaveBeenCalled();
  });

  it('does nothing unless the operator types yes', async () => {
    const { t, deps } = setup({ typed: lines(EMAIL, NAME, PASSWORD, PASSWORD, 'y') });
    await expect(runSeedAdmin(deps)).resolves.toBe(EXIT.REFUSED);
    expect(t.written()).toContain('Cancelled. Nothing was changed.');
    expect(deps.bootstrap).not.toHaveBeenCalled();
  });

  it('stops on ctrl-c and restores the terminal', async () => {
    const { t, deps } = setup({ typed: `${EMAIL}\r${NAME}\rVelv\u0003` });
    await expect(runSeedAdmin(deps)).resolves.toBe(EXIT.CANCELLED);
    expect(deps.bootstrap).not.toHaveBeenCalled();
    expect(t.input.rawModes.at(-1)).toBe(false);
  });

  it('reports a refusal from the bootstrap itself (for example a run that raced it)', async () => {
    const { t, deps } = setup({
      typed: lines(EMAIL, NAME, PASSWORD, PASSWORD, 'yes'),
      bootstrap: async () => {
        throw new AdminBootstrapError('ALREADY_BOOTSTRAPPED', 'An administrator already exists.');
      },
    });
    await expect(runSeedAdmin(deps)).resolves.toBe(EXIT.REFUSED);
    expect(t.written()).toContain('Not created: An administrator already exists.');
  });

  it('lets unexpected errors through, with the terminal restored', async () => {
    const { t, deps } = setup({
      typed: lines(EMAIL, NAME, PASSWORD, PASSWORD, 'yes'),
      bootstrap: async () => {
        throw new Error('connection lost');
      },
    });
    await expect(runSeedAdmin(deps)).rejects.toThrow('connection lost');
    expect(t.input.rawModes.at(-1)).toBe(false);
  });

  it('refuses to run without an interactive terminal', async () => {
    const { deps } = setup();
    deps.input.isTTY = false;
    await expect(runSeedAdmin(deps)).rejects.toThrow(TerminalRequiredError);
    expect(deps.bootstrap).not.toHaveBeenCalled();
  });
});
