// accounts: one document per customer or system account.
//
// balancePaise is a cached projection of the ledger: Σ credits − Σ debits of the account's
// ledger_entries. It is changed ONLY by ledger.service.js, inside the same MongoDB transaction
// that inserts the entries that justify the change. Nothing else writes it.
//
// Customer accounts can never go below zero (the debit is a conditional update). The system
// funding account is the source of simulated money and runs negative: the sum of every account's
// balance is therefore always exactly 0.
import mongoose from 'mongoose';
import { SUPPORTED_CURRENCIES } from '../../lib/money.js';

export const ACCOUNT_KINDS = Object.freeze(['customer', 'system']);
export const ACCOUNT_TYPES = Object.freeze(['savings', 'system']);
export const ACCOUNT_STATUSES = Object.freeze(['active', 'frozen', 'closed']);

const paise = {
  type: Number,
  required: true,
  validate: { validator: Number.isSafeInteger, message: 'must be an integer number of paise' },
};

const accountSchema = new mongoose.Schema(
  {
    // 12 digits, random, never sequential. The only identifier shown to other customers.
    accountNumber: { type: String, required: true, match: /^\d{12}$/ },
    kind: { type: String, required: true, enum: ACCOUNT_KINDS },
    ownerUserId: { type: mongoose.Schema.Types.ObjectId, default: null },
    // Customer accounts: 1..MAX_ACCOUNTS_PER_CUSTOMER, unique per owner. The unique index makes the
    // per-customer limit, and the single opening credit on slot 1, race-free.
    ownerSlot: { type: Number, default: null, min: 1 },
    // Set only on system accounts, e.g. "funding".
    systemCode: { type: String, default: null, match: /^[a-z_]{1,32}$/ },
    type: { type: String, required: true, enum: ACCOUNT_TYPES },
    status: { type: String, required: true, enum: ACCOUNT_STATUSES, default: 'active' },
    currency: { type: String, required: true, enum: SUPPORTED_CURRENCIES, default: 'INR' },
    balancePaise: { ...paise, default: 0 },
    // Reserved for holds (not used yet). Available balance = balancePaise − holdPaise.
    holdPaise: { ...paise, default: 0, min: 0 },
    // Incremented on every balance change (optimistic-concurrency marker and audit aid).
    version: { type: Number, required: true, default: 0 },
    createdAt: { type: Date, required: true },
    updatedAt: { type: Date, required: true },
  },
  { collection: 'accounts', strict: 'throw', versionKey: false },
);

accountSchema.index({ accountNumber: 1 }, { unique: true, name: 'uniq_account_number' });
accountSchema.index({ ownerUserId: 1, createdAt: 1 }, { name: 'by_owner' });
accountSchema.index(
  { ownerUserId: 1, ownerSlot: 1 },
  { unique: true, name: 'uniq_owner_slot', partialFilterExpression: { kind: 'customer' } },
);
accountSchema.index(
  { systemCode: 1 },
  { unique: true, name: 'uniq_system_code', partialFilterExpression: { kind: 'system' } },
);

export const Account = mongoose.models.Account ?? mongoose.model('Account', accountSchema);

/** "••••1234": the only form of another customer's account number we ever return. */
export const maskAccountNumber = (accountNumber) => `••••${String(accountNumber).slice(-4)}`;

export const availableBalance = (account) => account.balancePaise - (account.holdPaise ?? 0);
