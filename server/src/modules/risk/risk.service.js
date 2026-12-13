// Transfer risk flags: assessment at posting time (inside the transfer's transaction) and the
// staff review queue.
import mongoose from 'mongoose';
import { inList, toObjectId } from '../../db/query.js';
import { AppError } from '../../lib/errors.js';
import { pageMeta } from '../../lib/response.js';
import { Account } from '../accounts/account.model.js';
import { User } from '../auth/models/index.js';
import { Journal } from '../ledger/ledger.models.js';
import { assessTransfer, RISK_RULES } from './risk.rules.js';
import { RiskFlag } from './riskFlag.model.js';

/**
 * Assess a just-posted transfer and store a flag if any rule matched. Runs inside the transfer's
 * transaction (dbSession), so the flag commits or rolls back with the money.
 * @returns {Promise<object | null>} the flag, or null when nothing matched
 */
export async function assessAndFlagTransfer(
  dbSession,
  { clock, journal, source, balanceAfterPaise, beneficiary, userId },
) {
  const now = clock.now();
  const recentTransferCount = await Journal.countDocuments({
    type: 'transfer',
    fromAccountId: source._id,
    postedAt: mongoose.trusted({ $gte: new Date(now - RISK_RULES.RAPID_TRANSFERS.windowMs) }),
  }).session(dbSession);
  const assessment = assessTransfer({
    amountPaise: journal.amountPaise,
    balanceBeforePaise: balanceAfterPaise + journal.amountPaise,
    beneficiaryCreatedAt: beneficiary?.createdAt ?? null,
    recentTransferCount,
    now,
  });
  if (assessment.reasons.length === 0) return null;
  const [flag] = await RiskFlag.create(
    [
      {
        journalId: journal._id,
        reference: journal.reference,
        accountId: source._id,
        userId,
        amountPaise: journal.amountPaise,
        score: assessment.score,
        level: assessment.level,
        reasons: assessment.reasons,
        createdAt: new Date(now),
      },
    ],
    { session: dbSession },
  );
  return flag;
}

/** Risk summary per journal ID, for the admin transaction monitor. */
export async function riskByJournal(journalIds) {
  if (journalIds.length === 0) return new Map();
  const flags = await RiskFlag.find({ journalId: inList(journalIds) })
    .select('journalId level score status reasons.code')
    .lean();
  return new Map(
    flags.map((f) => [
      String(f.journalId),
      {
        id: String(f._id),
        level: f.level,
        score: f.score,
        status: f.status,
        codes: f.reasons.map((r) => r.code),
      },
    ]),
  );
}

export function createRiskService({ clock, audit }) {
  async function listFlags({ page, pageSize, status, level }) {
    const filter = { ...(status ? { status } : {}), ...(level ? { level } : {}) };
    const [flags, totalItems, openCount] = await Promise.all([
      RiskFlag.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      RiskFlag.countDocuments(filter),
      RiskFlag.countDocuments({ status: 'open' }),
    ]);
    if (flags.length === 0) {
      return { items: [], meta: { ...pageMeta(page, pageSize, totalItems), openCount } };
    }
    const [accounts, users] = await Promise.all([
      Account.find({ _id: inList(flags.map((f) => f.accountId)) })
        .select('accountNumber')
        .lean(),
      User.find({ _id: inList(flags.map((f) => f.userId)) })
        .select('fullName email')
        .lean(),
    ]);
    const accountById = new Map(accounts.map((a) => [String(a._id), a]));
    const userById = new Map(users.map((u) => [String(u._id), u]));
    const items = flags.map((f) => ({
      id: String(f._id),
      journalId: String(f.journalId),
      reference: f.reference,
      amountPaise: f.amountPaise,
      score: f.score,
      level: f.level,
      reasons: f.reasons,
      status: f.status,
      account: {
        id: String(f.accountId),
        accountNumber: accountById.get(String(f.accountId))?.accountNumber ?? null,
      },
      customer: {
        id: String(f.userId),
        fullName: userById.get(String(f.userId))?.fullName ?? null,
        email: userById.get(String(f.userId))?.email ?? null,
      },
      reviewedAt: f.reviewedAt ? new Date(f.reviewedAt).toISOString() : null,
      reviewNote: f.reviewNote,
      createdAt: new Date(f.createdAt).toISOString(),
    }));
    return { items, meta: { ...pageMeta(page, pageSize, totalItems), openCount } };
  }

  async function review(auth, flagId, { note }, req) {
    const flag = await RiskFlag.findById(toObjectId(flagId)).select('_id status journalId').lean();
    if (!flag) throw AppError.notFound('Risk flag not found');
    if (flag.status === 'reviewed') throw AppError.conflict('This flag has already been reviewed');
    const reviewedAt = new Date(clock.now());
    const result = await RiskFlag.updateOne(
      { _id: flag._id, status: 'open' },
      {
        $set: {
          status: 'reviewed',
          reviewedByUserId: auth.user._id,
          reviewedAt,
          reviewNote: note ?? '',
        },
      },
    );
    if (result.modifiedCount !== 1) {
      throw AppError.conflict('This flag has already been reviewed');
    }
    await audit.record({
      type: 'risk_flag_reviewed',
      outcome: 'success',
      severity: 'info',
      userId: auth.user._id,
      sessionId: auth.session._id,
      req,
      details: { flagId: String(flag._id), journalId: String(flag.journalId) },
    });
    return { id: String(flag._id), status: 'reviewed', reviewedAt: reviewedAt.toISOString() };
  }

  return Object.freeze({ listFlags, review });
}
