// Unit tests for display, URL parameter, and ApiError helpers. Run with `npm test -w client`.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiError } from './api.js';
import { firstInitial, groupAccountNumber, parsePageParam, typeLabel } from './format.js';

describe('format and URL helpers', () => {
  it('parsePageParam returns positive integers and falls back to 1 for invalid values', () => {
    assert.equal(parsePageParam(null), 1);
    assert.equal(parsePageParam(''), 1);
    assert.equal(parsePageParam('0'), 1);
    assert.equal(parsePageParam('-3'), 1);
    assert.equal(parsePageParam('1.5'), 1);
    assert.equal(parsePageParam('abc'), 1);
    assert.equal(parsePageParam('1'), 1);
    assert.equal(parsePageParam('4'), 4);
  });

  it('firstInitial handles leading whitespace, empty strings and surrogate pairs', () => {
    assert.equal(firstInitial('Asha Verma'), 'A');
    assert.equal(firstInitial('  priya'), 'P');
    assert.equal(firstInitial(''), '?');
    assert.equal(firstInitial(null), '?');
    assert.equal(firstInitial('🚀 Launch'), '🚀');
  });

  it('groupAccountNumber and typeLabel format identifiers cleanly', () => {
    assert.equal(groupAccountNumber('123456789012'), '1234 5678 9012');
    assert.equal(groupAccountNumber(null), '—');
    assert.equal(typeLabel('opening_credit'), 'Opening credit');
    assert.equal(typeLabel('custom'), 'custom');
  });
});

describe('ApiError', () => {
  it('fieldMessage reads body.<field> validation messages and withMessage preserves ApiError', () => {
    const err = new ApiError({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Validation failed',
      details: [{ path: 'body.email', message: 'Enter a valid email address' }],
      requestId: 'req-1',
    });
    assert.equal(err.fieldMessage('email'), 'Enter a valid email address');
    assert.equal(err.fieldMessage('missing'), undefined);

    const updated = err.withMessage('Updated message');
    assert.ok(updated instanceof ApiError);
    assert.equal(updated.message, 'Updated message');
    assert.equal(updated.code, 'VALIDATION_ERROR');
    assert.equal(updated.requestId, 'req-1');
    assert.equal(updated.fieldMessage('email'), 'Enter a valid email address');
  });
});
