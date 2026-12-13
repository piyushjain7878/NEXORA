// Developer unit tests for the transfer risk rules (pure function, integer paise).
import { assessTransfer, levelForScore } from '../../src/modules/risk/risk.rules.js';

const NOW = Date.parse('2027-01-01T12:00:00.000Z');
const HOUR = 60 * 60_000;
const base = {
  amountPaise: 100_000, // ₹1,000
  balanceBeforePaise: 1_000_000, // ₹10,000
  beneficiaryCreatedAt: null,
  recentTransferCount: 1,
  now: NOW,
};
const codes = (input) => assessTransfer({ ...base, ...input }).reasons.map((r) => r.code);

describe('transfer risk rules', () => {
  it('an ordinary transfer matches nothing', () => {
    expect(assessTransfer(base)).toEqual({ score: 0, level: 'low', reasons: [] });
  });

  it('HIGH_VALUE from ₹50,000 exactly', () => {
    const big = { balanceBeforePaise: 100_000_000 };
    expect(codes({ ...big, amountPaise: 4_999_999 })).toEqual([]);
    expect(codes({ ...big, amountPaise: 5_000_000 })).toEqual(['HIGH_VALUE']);
  });

  it('NEW_PAYEE when the beneficiary is less than 24 hours old', () => {
    expect(codes({ beneficiaryCreatedAt: new Date(NOW - 24 * HOUR + 1) })).toEqual(['NEW_PAYEE']);
    expect(codes({ beneficiaryCreatedAt: new Date(NOW - 24 * HOUR) })).toEqual([]);
    expect(codes({ beneficiaryCreatedAt: null })).toEqual([]);
  });

  it('DRAINS_BALANCE at 90% of the balance, integer arithmetic, not for small amounts', () => {
    expect(codes({ amountPaise: 900_000 })).toEqual(['DRAINS_BALANCE']);
    expect(codes({ amountPaise: 899_999 })).toEqual([]);
    // ₹900 of ₹1,000 is 90%, but below the ₹1,000 minimum.
    expect(codes({ amountPaise: 90_000, balanceBeforePaise: 100_000 })).toEqual([]);
    expect(codes({ amountPaise: 100_000, balanceBeforePaise: 100_000 })).toEqual([
      'DRAINS_BALANCE',
    ]);
    // Exact BigInt comparison even when balanceBeforePaise * 9 would exceed MAX_SAFE_INTEGER.
    expect(codes({ amountPaise: 100_000, balanceBeforePaise: Number.MAX_SAFE_INTEGER })).toEqual(
      [],
    );
    // Exact BigInt comparison even when balanceBeforePaise * 9 would exceed MAX_SAFE_INTEGER.
    expect(codes({ amountPaise: 100_000, balanceBeforePaise: Number.MAX_SAFE_INTEGER })).toEqual(
      [],
    );
  });

  it('RAPID_TRANSFERS from the third transfer in the window', () => {
    expect(codes({ recentTransferCount: 2 })).toEqual([]);
    expect(codes({ recentTransferCount: 3 })).toEqual(['RAPID_TRANSFERS']);
  });

  it('adds weights and maps the score to a level', () => {
    const all = assessTransfer({
      amountPaise: 5_000_000,
      balanceBeforePaise: 5_000_000,
      beneficiaryCreatedAt: new Date(NOW - HOUR),
      recentTransferCount: 5,
      now: NOW,
    });
    expect(all.reasons.map((r) => r.code)).toEqual([
      'HIGH_VALUE',
      'NEW_PAYEE',
      'DRAINS_BALANCE',
      'RAPID_TRANSFERS',
    ]);
    expect(all).toMatchObject({ score: 115, level: 'high' });
    expect(levelForScore(25)).toBe('low');
    expect(levelForScore(30)).toBe('medium');
    expect(levelForScore(59)).toBe('medium');
    expect(levelForScore(60)).toBe('high');
    for (const r of all.reasons) expect(r.message).toEqual(expect.any(String));
  });
});
