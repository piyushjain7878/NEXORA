// notifications: in-app messages to a customer about their own money and accounts.
//
// Money-related notifications are written in the same transaction as the journal they describe,
// so they exist exactly once (an idempotent replay never executes again). The document carries
// facts only (type, amount, counterparty display name, reference); the client words them.
import mongoose from 'mongoose';

export const NOTIFICATION_TYPES = Object.freeze([
  'transfer_sent',
  'transfer_received',
  'own_transfer',
  'deposit_received',
  'transaction_reversed',
  'account_frozen',
  'account_unfrozen',
]);

const notificationSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true },
    type: { type: String, required: true, enum: NOTIFICATION_TYPES },
    accountId: { type: mongoose.Schema.Types.ObjectId, default: null },
    accountNumberMasked: { type: String, default: null },
    journalId: { type: mongoose.Schema.Types.ObjectId, default: null },
    reference: { type: String, default: null },
    amountPaise: { type: Number, default: null },
    // Shortened display name of the other party ("Ravi I.", "NEXORA (simulation)").
    counterpartyName: { type: String, default: null },
    readAt: { type: Date, default: null },
    createdAt: { type: Date, required: true },
  },
  { collection: 'notifications', strict: 'throw', versionKey: false },
);

notificationSchema.index({ userId: 1, createdAt: -1 }, { name: 'by_user_time' });
notificationSchema.index({ userId: 1, readAt: 1 }, { name: 'by_user_unread' });

export const Notification =
  mongoose.models.Notification ?? mongoose.model('Notification', notificationSchema);
