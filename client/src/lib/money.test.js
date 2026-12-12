// Client money handling: string/BigInt only, integer paise out. Run with `npm test -w client`.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatPaise, parseRupeesToPaise, sumPaise } from './money.js';

describe('parseRupeesToPaise', () => {
  const ok = (text) => parseRupeesToPaise(text).paise;

  it('converts typed rupees to exact integer paise', () => {
    assert.equal(ok('1'), 100);
    assert.equal(ok('1.5'), 150);
    assert.equal(ok('1.15'), 115); // 1.15 * 100 would be 114.99999999999999
    assert.equal(ok('0.01'), 1);
    assert.equal(ok('1,234.50'), 123_450);
    assert.equal(ok('12,34,567.89'), 123_456_789);
    assert.equal(ok(' ₹ 2500 '), 250_000);
    assert.equal(ok('10.'), 1_000);
  });

  it('refuses invalid precision, signs, zero and junk', () => {
    for (const bad of ['1.234', '0', '0.00', '-5', '+5', 'abc', '1e3', '1,23', '', '1.2.3', '١٢']) {
      const result = parseRupeesToPaise(bad);
      assert.equal(result.ok, false, `expected ${JSON.stringify(bad)} to be refused`);
    }
    assert.match(parseRupeesToPaise('1.234').error, /two decimal places/);
  });

  it('applies an upper limit', () => {
    assert.equal(parseRupeesToPaise('10,00,000', { maxPaise: 100_000_000 }).ok, true);
    assert.equal(parseRupeesToPaise('10,00,000.01', { maxPaise: 100_000_000 }).ok, false);
    assert.equal(parseRupeesToPaise('99999999999999999').ok, false);
  });
});

describe('formatPaise', () => {
  it('uses Indian grouping and exact paise', () => {
    assert.equal(formatPaise(0), '₹0.00');
    assert.equal(formatPaise(5), '₹0.05');
    assert.equal(formatPaise(123_456_789), '₹12,34,567.89');
    assert.equal(formatPaise(-250_075), '−₹2,500.75');
    assert.equal(formatPaise(100, { signed: true }), '+₹1.00');
    assert.equal(formatPaise(1.5), '—');
  });

  it('round-trips with the parser', () => {
    for (const paise of [1, 99, 100, 123_450, 100_000_000]) {
      assert.equal(parseRupeesToPaise(formatPaise(paise)).paise, paise);
    }
  });
});

describe('sumPaise', () => {
  it('adds integers exactly and refuses non-integers', () => {
    assert.equal(sumPaise([1_000_000, 250_075, 0]), 1_250_075);
    assert.equal(sumPaise([]), 0);
    assert.equal(sumPaise([1, 0.5]), null);
  });
});
