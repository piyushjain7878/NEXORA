// Staff operations on the financial core. Money-moving and status-changing actions are
// idempotent, need a fresh step-up grant (consumed after validation and the idempotency check),
// and are written to the security audit log.
import mongoose from 'mongoose';
import { escapeRegex, inList, toObjectId } from '../../db/query.js';
import { AppError } from '../../lib/errors.js';
import { pageMeta } from '../../lib/response.js';
import { ROLES } from '../auth/roles.js';
import { User } from '../auth/models/index.js';
import { consumeStepUp } from '../auth/session.rules.js';
import { requestFingerprint, runIdempotent } from '../idempotency/idempotency.js';
import { notifyAccountOwners } from '../notifications/notifications.service.js';
import { riskByJournal } from '../risk/risk.service.js';
import { Journal } from '../ledger/ledger.models.js';
import {
  ensureSystemAccount,
  postJournal,
  reconcileLedger,
  SYSTEM_ACCOUNTS,
} from '../ledger/ledger.service.js';
import { Account } from './account.model.js';
import { SYSTEM_DISPLAY_NAME } from './banking.views.js';

const REVERSIBLE = new Set(['opening_credit', 'deposit', 'transfer']);

/**
 * @param {ReturnType<import('../auth/auth.context.js').createAuthContext>} ctx
 */
export function createAdminBankingService(ctx) {
  const { clock, audit } = ctx;

  async function listCustomers({ page, pageSize, q }) {
    const filter = { role: ROLES.CUSTOMER };
    if (q)
      filter.emailNormalized = mongoose.trusted({ $regex: `^${escapeRegex(q.toLowerCase())}` });
    const [users, totalItems] = await Promise.all([
      User.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      User.countDocuments(filter),
    ]);
    const accounts =
      users.length > 0
        ? await Account.find({
            ownerUserId: inList(users.map((u) => u._id)),
            kind: 'customer',
          })
            .sort({ createdAt: 1 })
            .lean()
        : [];
    const byOwner = new Map();
    for (const a of accounts) {
      const key = String(a.ownerUserId);
      byOwner.set(key, [...(byOwner.get(key) ?? []), a]);
    }
    const items = users.map((u) => ({
      id: String(u._id),
      email: u.email,
      fullName: u.fullName,
      status: u.status,
      createdAt: new Date(u.createdAt).toISOString(),
      accounts: (byOwner.get(String(u._id)) ?? []).map((a) => ({
        id: String(a._id),
        accountNumber: a.accountNumber,
        status: a.status,
        balancePaise: a.balancePaise,
      })),
    }));
    return { items, meta: pageMeta(page, pageSize, totalItems) };
  }

  async function describeAccounts(ids) {
    if (ids.length === 0) return new Map();
    const accounts = await Account.find({ _id: inList(ids) }).lean();
    const ownerIds = accounts.map((a) => a.ownerUserId).filter(Boolean);
    const owners =
      ownerIds.length > 0
        ? await User.find({ _id: inList(ownerIds) })
            .select('fullName email')
            .lean()
        : [];
    const ownerById = new Map(owners.map((u) => [String(u._id), u]));
    return new Map(
      accounts.map((a) => [
        String(a._id),
        {
          id: String(a._id),
          accountNumber: a.accountNumber,
          kind: a.kind,
          ownerName:
            a.kind === 'system'
              ? SYSTEM_DISPLAY_NAME
              : (ownerById.get(String(a.ownerUserId))?.fullName ?? null),
        },
      ]),
    );
  }

  async function listTransactions({ page, pageSize, type, accountId }) {
    const filter = {};
    if (type) filter.type = type;
    if (accountId) {
      filter.$or = [
        { fromAccountId: toObjectId(accountId) },
        { toAccountId: toObjectId(accountId) },
      ];
    }
    const query = accountId ? mongoose.trusted(filter) : filter;
    const [journals, totalItems] = await Promise.all([
      Journal.find(query)
        .sort({ postedAt: -1, _id: -1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      Journal.countDocuments(query),
    ]);
    if (journals.length === 0) {
      return { items: [], meta: pageMeta(page, pageSize, totalItems) };
    }
    const journalIds = journals.map((j) => j._id);
    const [accounts, reversals, risk] = await Promise.all([
      describeAccounts(journals.flatMap((j) => [j.fromAccountId, j.toAccountId])),
      Journal.find({ reversalOfJournalId: inList(journalIds) })
        .select('reversalOfJournalId reference')
        .lean(),
      riskByJournal(journalIds),
    ]);
    const reversedBy = new Map(reversals.map((r) => [String(r.reversalOfJournalId), r.reference]));
    const items = journals.map((j) => ({
      id: String(j._id),
      reference: j.reference,
      type: j.type,
      amountPaise: j.amountPaise,
      currency: j.currency,
      description: j.description,
      from: accounts.get(String(j.fromAccountId)) ?? null,
      to: accounts.get(String(j.toAccountId)) ?? null,
      initiatedByUserId: j.initiatedByUserId ? String(j.initiatedByUserId) : null,
      reversalOf: j.reversalOfJournalId ? String(j.reversalOfJournalId) : null,
      reversedBy: reversedBy.get(String(j._id)) ?? null,
      risk: risk.get(String(j._id)) ?? null,
      postedAt: new Date(j.postedAt).toISOString(),
    }));
    return { items, meta: pageMeta(page, pageSize, totalItems) };
  }

  async function setAccountStatus(auth, accountId, { status }, req) {
    const account = await Account.findOne({ _id: toObjectId(accountId), kind: 'customer' }).lean();
    if (!account) throw AppError.notFound('Account not found');
    await consumeStepUp(ctx, auth.session._id);
    if (account.status === 'closed') throw AppError.unprocessable('A closed account cannot change');
    await Account.updateOne(
      { _id: account._id, kind: 'customer' },
      { $set: { status, updatedAt: new Date(clock.now()) } },
    );
    await audit.record({
      type: 'account_status_changed',
      outcome: 'success',
      severity: 'warning',
      userId: auth.user._id,
      sessionId: auth.session._id,
      req,
      details: { accountId: String(account._id), from: account.status, to: status },
    });
    if (account.status !== status) {
      await notifyAccountOwners(null, { clock }, [
        { account, type: status === 'frozen' ? 'account_frozen' : 'account_unfrozen' },
      ]);
    }
    return { id: String(account._id), status };
  }

  async function deposit(auth, accountId, body, key, req) {
    let funding;
    const result = await runIdempotent({
      clock,
      userId: auth.user._id,
      key,
      fingerprint: requestFingerprint('admin:deposit', { accountId, ...body }),
      beforeExecute: async () => {
        const target = await Account.exists({ _id: toObjectId(accountId), kind: 'customer' });
        if (!target) throw AppError.notFound('Account not found');
        await consumeStepUp(ctx, auth.session._id);
        // Outside the transaction: a snapshot started earlier would not see a new system account.
        funding = await ensureSystemAccount(SYSTEM_ACCOUNTS.FUNDING, clock);
      },
      execute: async (dbSession) => {
        const accountOid = toObjectId(accountId);
        const { journal, entries } = await postJournal(dbSession, {
          clock,
          type: 'deposit',
          fromAccountId: funding._id,
          toAccountId: accountOid,
          amountPaise: body.amountPaise,
          description: body.note ?? 'Simulated deposit',
          initiatedByUserId: auth.user._id,
        });
        const target = await Account.findById(accountOid).session(dbSession).lean();
        await notifyAccountOwners(dbSession, { clock }, [
          {
            account: target,
            type: 'deposit_received',
            journal,
            counterpartyName: SYSTEM_DISPLAY_NAME,
          },
        ]);
        return {
          status: 201,
          body: {
            id: String(journal._id),
            reference: journal.reference,
            type: 'deposit',
            amountPaise: journal.amountPaise,
            currency: journal.currency,
            accountId,
            balanceAfterPaise: entries.find((e) => e.side === 'credit').balanceAfterPaise,
            postedAt: journal.postedAt.toISOString(),
          },
        };
      },
    });
    if (!result.replayed) {
      await audit.record({
        type: 'admin_deposit',
        outcome: 'success',
        severity: 'warning',
        userId: auth.user._id,
        sessionId: auth.session._id,
        req,
        details: { accountId, journalId: result.body.id, amountPaise: body.amountPaise },
      });
    }
    return result;
  }

  async function reverse(auth, journalId, body, key, req) {
    const result = await runIdempotent({
      clock,
      userId: auth.user._id,
      key,
      fingerprint: requestFingerprint('admin:reversal', { journalId, ...body }),
      beforeExecute: async () => {
        const original = await Journal.findById(toObjectId(journalId)).lean();
        if (!original) throw AppError.notFound('Transaction not found');
        if (!REVERSIBLE.has(original.type)) {
          throw AppError.unprocessable('A reversal cannot itself be reversed');
        }
        if (await Journal.exists({ reversalOfJournalId: original._id })) {
          throw AppError.conflict('This transaction has already been reversed');
        }
        await consumeStepUp(ctx, auth.session._id);
      },
      execute: async (dbSession) => {
        const original = await Journal.findById(toObjectId(journalId)).session(dbSession).lean();
        // Compensating entry: the mirror image of the original, never an edit of it.
        let posted;
        try {
          posted = await postJournal(dbSession, {
            clock,
            type: 'reversal',
            fromAccountId: original.toAccountId,
            toAccountId: original.fromAccountId,
            amountPaise: original.amountPaise,
            description: `Reversal of ${original.reference}: ${body.reason}`.slice(0, 140),
            initiatedByUserId: auth.user._id,
            reversalOfJournalId: original._id,
          });
        } catch (err) {
          if (err?.code === 11000) {
            throw AppError.conflict('This transaction has already been reversed');
          }
          throw err;
        }
        const parties = await Account.find({
          _id: inList([original.fromAccountId, original.toAccountId]),
        })
          .session(dbSession)
          .lean();
        await notifyAccountOwners(
          dbSession,
          { clock },
          parties.map((account) => ({
            account,
            type: 'transaction_reversed',
            journal: posted.journal,
          })),
        );
        return {
          status: 201,
          body: {
            id: String(posted.journal._id),
            reference: posted.journal.reference,
            type: 'reversal',
            reversalOf: String(original._id),
            amountPaise: posted.journal.amountPaise,
            currency: posted.journal.currency,
            postedAt: posted.journal.postedAt.toISOString(),
          },
        };
      },
    });
    if (!result.replayed) {
      await audit.record({
        type: 'admin_reversal',
        outcome: 'success',
        severity: 'high',
        userId: auth.user._id,
        sessionId: auth.session._id,
        req,
        details: { journalId, reversalJournalId: result.body.id },
      });
    }
    return result;
  }

  return Object.freeze({
    listCustomers,
    listTransactions,
    setAccountStatus,
    deposit,
    reverse,
    reconcile: reconcileLedger,
  });
}
