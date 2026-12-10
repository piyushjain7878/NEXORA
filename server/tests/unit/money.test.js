import {
  addPaise,
  assertPaise,
  DEFAULT_CURRENCY,
  formatPaise,
  parseRupeesToPaise,
  subtractPaise,
  SUPPORTED_CURRENCIES,
} from '../../src/lib/money.js';
import { AppError } from '../../src/lib/errors.js';

function expectValidationError(fn) {
  expect(fn).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR', status: 400 }));
}

describe('currency configuration', () => {
  it('supports INR only, as the default', () => {
    expect(DEFAULT_CURRENCY).toBe('INR');
    expect(SUPPORTED_CURRENCIES).toEqual(['INR']);
  });
});

describe('parseRupeesToPaise', () => {
  it.each([
    ['0', 0],
    ['0.5', 50],
    ['0.05', 5],
    ['1', 100],
    ['1.00', 100],
    ['1234.50', 123450],
    ['1,234.50', 123450], // Western grouping
    ['12,34,567.89', 123456789], // Indian grouping
    ['1,00,000', 10000000],
    ['  42.10  ', 4210], // surrounding whitespace tolerated
  ])('parses %p as %p paise', (input, expected) => {
    expect(parseRupeesToPaise(input)).toBe(expected);
  });

  it('is exact where floating point is not (0.1 + 0.2 class of bugs)', () => {
    expect(parseRupeesToPaise('0.29')).toBe(29); // 0.29 * 100 === 28.999999999999996 in floats
    expect(parseRupeesToPaise('1.15')).toBe(115); // 1.15 * 100 === 114.99999999999999
  });

  it('accepts the largest safe amount and rejects one paisa more', () => {
    expect(parseRupeesToPaise('90071992547409.91')).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => parseRupeesToPaise('90071992547409.92')).toThrow(AppError);
  });

  it.each([
    ['', 'empty'],
    ['   ', 'blank'],
    ['1.234', 'three decimals'],
    ['-5', 'negative sign'],
    ['+5', 'positive sign'],
    ['1e3', 'exponent'],
    ['.5', 'no integer part'],
    ['5.', 'dangling decimal point'],
    ['1,2,3', 'malformed grouping'],
    ['1,0000', 'malformed grouping'],
    ['12,34', 'grouping without a final group of three'],
    ['NaN', 'not a number'],
    ['Infinity', 'infinity'],
    ['₹100', 'currency symbol'],
    ['1'.repeat(33), 'over-long input'],
  ])('rejects %p (%s) with a VALIDATION_ERROR', (input) => {
    expectValidationError(() => parseRupeesToPaise(input));
  });

  const NOT_STRINGS = [100, 0.5, null, undefined, {}, ['1']];
  it.each(NOT_STRINGS)('rejects non-string input %p', (input) => {
    expectValidationError(() => parseRupeesToPaise(input));
  });
});

describe('assertPaise', () => {
  it('returns a valid positive integer unchanged', () => {
    expect(assertPaise(12345)).toBe(12345);
  });

  const NOT_PAISE = [1.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '100', null];
  it.each(NOT_PAISE)('rejects non-integer or unsafe value %p', (value) => {
    expectValidationError(() => assertPaise(value));
  });

  it('rejects zero and negatives by default, allows them when asked', () => {
    expect(() => assertPaise(0)).toThrow(AppError);
    expect(() => assertPaise(-1)).toThrow(AppError);
    expect(assertPaise(0, { allowZero: true })).toBe(0);
    expect(assertPaise(-1, { allowNegative: true })).toBe(-1);
  });

  it('names the field in the error details', () => {
    try {
      assertPaise(1.5, { name: 'transferAmount' });
      throw new Error('expected assertPaise to throw');
    } catch (err) {
      expect(err.details).toEqual([{ path: 'transferAmount', message: expect.any(String) }]);
    }
  });
});

describe('formatPaise', () => {
  it.each([
    [0, '₹0.00'],
    [5, '₹0.05'],
    [50, '₹0.50'],
    [100, '₹1.00'],
    [123450, '₹1,234.50'],
    [10000000, '₹1,00,000.00'],
    [123456789, '₹12,34,567.89'],
    [-123450, '-₹1,234.50'],
    [Number.MAX_SAFE_INTEGER, '₹9,00,71,99,25,47,409.91'],
  ])('formats %p paise as %p', (paise, expected) => {
    expect(formatPaise(paise)).toBe(expected);
  });

  it('can omit the currency symbol', () => {
    expect(formatPaise(123450, { symbol: false })).toBe('1,234.50');
  });

  it('round-trips with parseRupeesToPaise', () => {
    for (const paise of [0, 1, 99, 100, 101, 123456789, Number.MAX_SAFE_INTEGER]) {
      expect(parseRupeesToPaise(formatPaise(paise, { symbol: false }))).toBe(paise);
    }
  });

  it.each([[1.5], [Number.NaN], ['100']])('rejects non-integer input %p', (value) => {
    expect(() => formatPaise(value)).toThrow(TypeError);
  });
});

describe('addPaise / subtractPaise', () => {
  it('adds and subtracts exactly', () => {
    expect(addPaise(10, 20)).toBe(30);
    expect(subtractPaise(10, 20)).toBe(-10);
  });

  it('throws instead of silently losing precision on overflow', () => {
    expect(() => addPaise(Number.MAX_SAFE_INTEGER, 1)).toThrow(RangeError);
    expect(() => subtractPaise(Number.MIN_SAFE_INTEGER, 1)).toThrow(RangeError);
  });

  it('rejects non-integer operands', () => {
    expect(() => addPaise(0.1, 0.2)).toThrow(TypeError);
    expect(() => subtractPaise(1, '1')).toThrow(TypeError);
  });
});
