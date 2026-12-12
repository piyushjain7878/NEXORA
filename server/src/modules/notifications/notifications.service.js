// In-app notifications: written by the money and account services, read by the customer.
import mongoose from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { maskAccountNumber } from '../accounts/account.model.js';
import { pageMeta } from '../accounts/banking.views.js';
import { Notification } from './notification.model.js';

const oid = (id) => new mongoose.Types.ObjectId(String(id));

/**
 * Insert notifications for customer-owned accounts (system accounts and missing owners are
 * skipped). Pass the transaction's session so they commit or roll back with the money movement.
 * @param {import('mongoose').ClientSession | null} dbSession
 * @param {{ clock: { now(): number } }} deps
 * @param {Array<{ account: object, type: string, journal?: object, counterpartyName?: string }>} items
 */
export async function notifyAccountOwners(dbSession, { clock }, items) {
  const createdAt = new Date(clock.now());
  const docs = items
    .filter(({ account }) => account?.kind === 'customer' && account.ownerUserId)
    .map(({ account, type, journal, counterpartyName }) => ({
      userId: account.ownerUserId,
      type,
      accountId: account._id,
      accountNumberMasked: maskAccountNumber(account.accountNumber),
      journalId: journal?._id ?? null,
      reference: journal?.reference ?? null,
      amountPaise: journal?.amountPaise ?? null,
      counterpartyName: counterpartyName ?? null,
      createdAt,
    }));
  if (docs.length === 0) return;
  await Notification.insertMany(docs, dbSession ? { session: dbSession } : {});
}

function view(n) {
  return {
    id: String(n._id),
    type: n.type,
    accountId: n.accountId ? String(n.accountId) : null,
    accountNumberMasked: n.accountNumberMasked,
    reference: n.reference,
    amountPaise: n.amountPaise,
    counterpartyName: n.counterpartyName,
    read: n.readAt !== null,
    createdAt: new Date(n.createdAt).toISOString(),
  };
}

export function createNotificationsService({ clock }) {
  async function list(user, { page, pageSize, unread }) {
    const filter = { userId: user._id, ...(unread ? { readAt: null } : {}) };
    const [items, totalItems, unreadCount] = await Promise.all([
      Notification.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      Notification.countDocuments(filter),
      Notification.countDocuments({ userId: user._id, readAt: null }),
    ]);
    return {
      items: items.map(view),
      meta: { ...pageMeta(page, pageSize, totalItems), unreadCount },
    };
  }

  async function markRead(user, notificationId) {
    // Only the owner's own notification; an unknown or foreign ID is 404 either way.
    const found = await Notification.findOne({ _id: oid(notificationId), userId: user._id })
      .select('_id readAt')
      .lean();
    if (!found) throw AppError.notFound('Notification not found');
    if (found.readAt === null) {
      await Notification.updateOne(
        { _id: found._id, userId: user._id, readAt: null },
        { $set: { readAt: new Date(clock.now()) } },
      );
    }
  }

  async function markAllRead(user) {
    await Notification.updateMany(
      { userId: user._id, readAt: null },
      { $set: { readAt: new Date(clock.now()) } },
    );
  }

  return Object.freeze({ list, markRead, markAllRead });
}
