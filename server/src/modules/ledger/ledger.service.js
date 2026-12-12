// The ledger: the ONLY code that changes an account balance.
//
// postJournal() runs inside the caller's MongoDB transaction and either writes a complete,
// balanced journal (header + every line + every balance change) or throws, so the transaction
// rolls back and nothing is written. The invariants it enforces:
//
//   1. Amounts are positive safe integers of paise, all lines in INR (ADR 0003).
//   2. Σ debits === Σ credits, checked before any write.
//   3. Each account appears once; it must exist, be active, and match the currency.
//   4. A customer account is debited only if its available balance covers the amount. The check
//      is part of the update's filter, so it is atomic: two concurrent debits can never both pass
//      on the same funds (the loser's transaction hits a write conflict, is retried, and then sees
//      the new balance).
//   5. Balance changes and the entries that justify them commit together (same transaction).
import { randomInt } from 'node:crypto';
import mongoose from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { addPaise, assertPaise, DEFAULT_CURRENCY } from '../../lib/money.js';
import { Account } from '../accounts/account.model.js';
import { Journal, LedgerEntry } from './ledger.models.js';

export const SYSTEM_ACCOUNTS = Object.freeze({ FUNDING: 'funding' });

const REFERENCE_ALPHABET = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function newJournalReference() {
  let out = 'NXT';
  for (let i = 0; i < 10; i += 1) out += REFERENCE_ALPHABET[randomInt(REFERENCE_ALPHABET.length)];
  return out;
}

export function newAccountNumber() {
  return `${randomInt(1, 10)}${String(randomInt(0, 100_000_000_000)).padStart(11, '0')}`;
}

/**
 * Programming errors in a journal definition (unbalanced, malformed). Never caused by user input,
 * which is validated earlier: this is the last line of defence and surfaces as a 500.
 */
export class LedgerInvariantError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LedgerInvariantError';
  }
}

/** Check the lines of a journal without touching the database. */
export function assertBalanced(lines) {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new LedgerInvariantError('A journal needs at least two lines');
  }
  let debits = 0;
  let credits = 0;
  const seen = new Set();
  for (const line of lines) {
    if (line.side !== 'debit' && line.side !== 'credit') {
      throw new LedgerInvariantError('Each line must be a debit or a credit');
    }
    if (!Number.isSafeInteger(line.amountPaise) || line.amountPaise <= 0) {
      throw new LedgerInvariantError('Each line must be a positive integer number of paise');
    }
    const key = String(line.accountId);
    if (seen.has(key)) throw new LedgerInvariantError('An account may appear only once');
    seen.add(key);
    if (line.side === 'debit') debits = addPaise(debits, line.amountPaise);
    else credits = addPaise(credits, line.amountPaise);
  }
  if (debits !== credits) {
    throw new LedgerInvariantError(`Unbalanced journal: debits ${debits} ≠ credits ${credits}`);
  }
  return debits;
}

/** Find or create a system account (outside any transaction; idempotent and race-safe). */
export async function ensureSystemAccount(code, clock) {
  const existing = await Account.findOne({ kind: 'system', systemCode: code }).lean();
  if (existing) return existing;
  const now = new Date(clock.now());
  try {
    await Account.create({
      accountNumber: newAccountNumber(),
      kind: 'system',
      systemCode: code,
      ownerUserId: null,
      type: 'system',
      status: 'active',
      currency: DEFAULT_CURRENCY,
      balancePaise: 0,
      holdPaise: 0,
      version: 0,
      createdAt: now,
      updatedAt: now,
    });
  } catch (err) {
    if (err?.code !== 11000) throw err; // created concurrently
  }
  return Account.findOne({ kind: 'system', systemCode: code }).lean();
}

/**
 * Post a two-line journal: debit `fromAccountId`, credit `toAccountId`, inside `dbSession`.
 * @returns {Promise<{ journal: object, entries: object[] }>}
 */
export async function postJournal(
  dbSession,
  {
    clock,
    type,
    fromAccountId,
    toAccountId,
    amountPaise,
    description = '',
    initiatedByUserId = null,
    reversalOfJournalId = null,
  },
) {
  if (!dbSession) throw new LedgerInvariantError('postJournal must run inside a transaction');
  assertPaise(amountPaise, { name: 'amountPaise' });
  const lines = [
    { accountId: fromAccountId, side: 'debit', amountPaise, counterparty: toAccountId },
    { accountId: toAccountId, side: 'credit', amountPaise, counterparty: fromAccountId },
  ];
  assertBalanced(lines);

  const postedAt = new Date(clock.now());
  const journalId = new mongoose.Types.ObjectId();
  const accounts = Account.collection;
  const entries = [];

  // Lock order: by account ID, so concurrent journals touching the same two accounts conflict
  // early and deterministically.
  const ordered = lines
    .map((line, index) => ({ ...line, lineNo: index + 1 }))
    .sort((a, b) => String(a.accountId).localeCompare(String(b.accountId)));

  for (const line of ordered) {
    const accountId = new mongoose.Types.ObjectId(String(line.accountId));
    const account = await accounts.findOne({ _id: accountId }, { session: dbSession });
    if (!account) throw AppError.notFound('Account not found');
    if (account.currency !== DEFAULT_CURRENCY) {
      throw AppError.unprocessable('Only INR accounts are supported');
    }
    if (account.status !== 'active') {
      throw AppError.unprocessable(
        line.side === 'debit'
          ? 'The source account is not active'
          : 'The destination account cannot receive money',
      );
    }

    const delta = line.side === 'credit' ? line.amountPaise : -line.amountPaise;
    const filter = { _id: accountId, status: 'active', currency: DEFAULT_CURRENCY };
    if (line.side === 'debit' && account.kind === 'customer') {
      // Atomic no-overdraft guard on the available balance.
      filter.$expr = {
        $gte: [{ $subtract: ['$balancePaise', { $ifNull: ['$holdPaise', 0] }] }, line.amountPaise],
      };
    } else if (line.side === 'credit') {
      filter.balancePaise = { $lte: Number.MAX_SAFE_INTEGER - line.amountPaise };
    } else {
      filter.balancePaise = { $gte: Number.MIN_SAFE_INTEGER + line.amountPaise };
    }

    const updated = await accounts.findOneAndUpdate(
      filter,
      { $inc: { balancePaise: delta, version: 1 }, $set: { updatedAt: postedAt } },
      { session: dbSession, returnDocument: 'after' },
    );
    if (!updated) {
      if (line.side === 'debit' && account.kind === 'customer') throw AppError.insufficientFunds();
      throw AppError.unprocessable('The account cannot accept this amount');
    }
    entries.push({
      journalId,
      lineNo: line.lineNo,
      accountId,
      side: line.side,
      amountPaise: line.amountPaise,
      currency: DEFAULT_CURRENCY,
      balanceAfterPaise: updated.balancePaise,
      counterpartyAccountId: new mongoose.Types.ObjectId(String(line.counterparty)),
      postedAt,
    });
  }

  const [journal] = await Journal.create(
    [
      {
        _id: journalId,
        reference: newJournalReference(),
        type,
        currency: DEFAULT_CURRENCY,
        amountPaise,
        description,
        initiatedByUserId,
        fromAccountId,
        toAccountId,
        reversalOfJournalId,
        lineCount: entries.length,
        postedAt,
      },
    ],
    { session: dbSession },
  );
  entries.sort((a, b) => a.lineNo - b.lineNo);
  await LedgerEntry.insertMany(entries, { session: dbSession });
  return { journal: journal.toObject(), entries };
}

/**
 * Reconcile the whole ledger (read-only):
 *   - every journal's debits equal its credits and it has lineCount entries;
 *   - every account's cached balance equals Σ credits − Σ debits of its entries;
 *   - the balances of all accounts sum to zero.
 */
export async function reconcileLedger() {
  const [journalTotals, accountTotals, accounts] = await Promise.all([
    LedgerEntry.aggregate([
      {
        $group: {
          _id: '$journalId',
          debits: { $sum: { $cond: [{ $eq: ['$side', 'debit'] }, '$amountPaise', 0] } },
          credits: { $sum: { $cond: [{ $eq: ['$side', 'credit'] }, '$amountPaise', 0] } },
          lines: { $sum: 1 },
        },
      },
    ]),
    LedgerEntry.aggregate([
      {
        $group: {
          _id: '$accountId',
          net: {
            $sum: {
              $cond: [
                { $eq: ['$side', 'credit'] },
                '$amountPaise',
                { $multiply: ['$amountPaise', -1] },
              ],
            },
          },
        },
      },
    ]),
    Account.find({}, { balancePaise: 1 }).lean(),
  ]);
  const journals = await Journal.find({}, { lineCount: 1 }).lean();
  const linesByJournal = new Map(journalTotals.map((j) => [String(j._id), j]));
  const unbalancedJournals = journalTotals
    .filter((j) => j.debits !== j.credits)
    .map((j) => String(j._id));
  const incompleteJournals = journals
    .filter((j) => linesByJournal.get(String(j._id))?.lines !== j.lineCount)
    .map((j) => String(j._id));
  const netByAccount = new Map(accountTotals.map((a) => [String(a._id), a.net]));
  const mismatchedAccounts = accounts
    .filter((a) => (netByAccount.get(String(a._id)) ?? 0) !== a.balancePaise)
    .map((a) => String(a._id));
  const totalBalancePaise = accounts.reduce((sum, a) => addPaise(sum, a.balancePaise), 0);
  return {
    balanced:
      unbalancedJournals.length === 0 &&
      incompleteJournals.length === 0 &&
      mismatchedAccounts.length === 0 &&
      totalBalancePaise === 0,
    journalCount: journals.length,
    accountCount: accounts.length,
    totalBalancePaise,
    unbalancedJournals,
    incompleteJournals,
    mismatchedAccounts,
  };
}
