// Developer tests for the password policy and blocklist. (Not independent QA.)
import { normalizeEmail } from '../../src/modules/auth/email.js';
import {
  createBlocklist,
  getDefaultBlocklist,
  reduce,
} from '../../src/modules/auth/password/blocklist.js';
import {
  checkNewPassword,
  codePointLength,
  hasAscendingRun,
  normalizePassword,
  submittedPasswordSchema,
} from '../../src/modules/auth/password/policy.js';

// A password with no runs, repeats, list words or service name, cycled to any length.
const ALPHABET = 'Gk4!Rw9#Tz2&Mv7%Qx5@Hn';
const strong = (n) => Array.from({ length: n }, (_, i) => ALPHABET[i % ALPHABET.length]).join('');
const tiny = createBlocklist('password\nletmein\n123456\nqwerty123\n');
const check = (pw, email) => checkNewPassword(pw, { email, blocklist: tiny })?.code ?? null;

describe('normalisation helpers', () => {
  it('counts code points, not UTF-16 units', () => {
    expect(codePointLength('ab🦊')).toBe(3);
    expect('ab🦊'.length).toBe(4);
  });

  it('applies NFKC and repairs lone surrogates for verification', () => {
    expect(normalizePassword('ﬁ')).toBe('fi');
    expect(normalizePassword('ａ')).toBe('a');
    expect(normalizePassword('x\uD800').isWellFormed()).toBe(true);
  });

  it('normalises emails with NFKC, trim and lowercase', () => {
    expect(normalizeEmail('  Alice@Example.COM ')).toBe('alice@example.com');
    expect(normalizeEmail('ａｌｉｃｅ@example.com')).toBe('alice@example.com');
  });
});

describe('checkNewPassword: length', () => {
  it.each([
    [14, 'too_short'],
    [15, null],
    [128, null],
    [129, 'too_long'],
  ])('%i code points -> %s', (n, expected) => {
    expect(check(strong(n))).toBe(expected);
  });

  it('counts length after NFKC', () => {
    expect(check(`ﬁ${strong(13)}`)).toBeNull(); // 14 raw, 15 normalised
    expect(check(`é${strong(13)}`)).toBe('too_short'); // 15 raw, 14 normalised
  });

  it('counts an emoji as one character', () => {
    const fifteen = `${'🦊'.repeat(5)}${strong(10)}`;
    expect(codePointLength(fifteen)).toBe(15);
    expect(check(fifteen)).toBeNull();
  });

  it('refuses a password with a lone surrogate', () => {
    expect(check(`${strong(20)}\uD800`)).toBe('ill_formed');
  });

  it('refuses an enormous raw string before normalising it', () => {
    expect(check('a'.repeat(5000))).toBe('too_long');
  });

  it('keeps spaces and has no composition rules', () => {
    expect(check('quiet orchard lantern river')).toBeNull();
    expect(check('  leading and trailing spaces  ')).toBeNull();
  });
});

describe('checkNewPassword: content rules', () => {
  it('blocks a single repeated character, in any case', () => {
    expect(check('q'.repeat(16))).toBe('repeated');
    expect(check('Qq'.repeat(8))).toBe('repeated');
  });

  it.each(['Zt!qabcdefghWm#k', 'Wm#k12345678Zt!q', 'xxABCDEFGHyy-zz!'])(
    'blocks an ascending run of 8 (%s)',
    (pw) => {
      expect(check(pw)).toBe('sequence');
    },
  );

  it('allows a run of 7 and descending runs not in the list', () => {
    expect(check('zt!qabcdefg#wm9kp')).toBeNull();
    expect(check('Zt!q87654321Wm#kx')).toBeNull();
  });

  it('does not join letters and digits into one run', () => {
    expect(hasAscendingRun('wxyz0123')).toBe(false);
    expect(hasAscendingRun('stuvwxyz')).toBe(true);
  });

  it('blocks the email local part (3+ characters), case-insensitively', () => {
    const email = normalizeEmail('MariGold.Tester@example.com');
    expect(check('Vx#MariGold.Tester!9k', email)).toBe('personal');
    expect(check(`ab!${strong(16)}`, 'ab@example.com')).toBeNull();
  });

  it('blocks the service name', () => {
    expect(check('Tq7#Vm2!NEXORA@Pz4$')).toBe('service');
  });
});

describe('blocklist', () => {
  it('reduces by stripping edge digits and symbols and collapsing repeats', () => {
    expect(reduce('2024passsword!!')).toBe('pasword');
    expect(reduce('123456')).toBe('');
  });

  it('matches exact entries case-insensitively and after NFKC', () => {
    expect(tiny.isBlocked('PASSWORD')).toBe(true);
    expect(tiny.isBlocked('ｐａｓｓｗｏｒｄ')).toBe(true);
  });

  it('matches entries once edge digits and symbols are stripped', () => {
    expect(tiny.isBlocked('2024password!!')).toBe(true);
    expect(tiny.isBlocked('99letmein99')).toBe(true);
  });

  it('matches entries once repeated characters are collapsed', () => {
    expect(tiny.isBlocked('passsswordd')).toBe(true);
  });

  it('never matches every all-digit password through an empty reduced entry', () => {
    expect(tiny.isBlocked('839201746583920174')).toBe(false);
  });

  it('loads the bundled NCSC list', () => {
    const list = getDefaultBlocklist();
    // 99,840 lines; entries differing only in case fold together (97,746 distinct).
    expect(list.size).toBeGreaterThan(95_000);
    expect(list.isBlocked('passwordpassword')).toBe(true);
    expect(list.isBlocked('1q2w3e4r5t6y7u8i')).toBe(true);
    expect(list.isBlocked(strong(20))).toBe(false);
  });

  it('is applied by checkNewPassword with the default list', () => {
    expect(checkNewPassword('2024passwordpassword!!')?.code).toBe('common');
    expect(checkNewPassword('ｐａｓｓｗｏｒｄｐａｓｓｗｏｒｄ')?.code).toBe('common');
    expect(checkNewPassword(strong(20))).toBeNull();
  });

  it('never puts the password in the problem it returns', () => {
    const pw = 'Vx#MariGold.Tester!9k';
    const problem = checkNewPassword(pw, { email: 'marigold.tester@example.com' });
    expect(JSON.stringify(problem)).not.toContain(pw);
  });
});

describe('submittedPasswordSchema (login, step-up, unlock)', () => {
  it('returns the NFKC form', () => {
    expect(submittedPasswordSchema.parse('ﬁx')).toBe('fix');
  });

  it('accepts 1 and 1,024 code points without applying the policy', () => {
    expect(submittedPasswordSchema.safeParse('p').success).toBe(true);
    expect(submittedPasswordSchema.safeParse('a'.repeat(1024)).success).toBe(true);
    expect(submittedPasswordSchema.safeParse('password').success).toBe(true);
  });

  it('rejects empty and over-long values', () => {
    expect(submittedPasswordSchema.safeParse('').success).toBe(false);
    expect(submittedPasswordSchema.safeParse('a'.repeat(1025)).success).toBe(false);
    expect(submittedPasswordSchema.safeParse('a'.repeat(5000)).success).toBe(false);
    expect(submittedPasswordSchema.safeParse('🦊'.repeat(1025)).success).toBe(false);
  });

  it('rejects non-strings', () => {
    expect(submittedPasswordSchema.safeParse({ $ne: '' }).success).toBe(false);
    expect(submittedPasswordSchema.safeParse(12345).success).toBe(false);
  });
});
