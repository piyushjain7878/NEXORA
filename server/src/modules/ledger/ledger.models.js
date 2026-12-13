// journals and ledger_entries: the double-entry ledger.
//
//   journal       one financial event (opening credit, deposit, transfer, reversal). Created
//                 already posted, in the same transaction as its entries; never updated.
//   ledger entry  one debit or credit line of a journal on one account. Never updated or deleted.
//
// Every journal's debits equal its credits (checked before anything is written, by
// ledger.service.js). A mistake is corrected with a compensating reversal journal, never by
// editing history; a unique index allows at most one reversal per journal.
//
// Immutability is enforced in the application: every Mongoose update/delete/replace path on these
// models throws. (The database user could still bypass it; see docs/limitations.md.)
import mongoose from 'mongoose';
import { SUPPORTED_CURRENCIES } from '../../lib/money.js';

export const JOURNAL_TYPES = Object.freeze(['opening_credit', 'deposit', 'transfer', 'reversal']);
export const ENTRY_SIDES = Object.freeze(['debit', 'credit']);

const positivePaise = {
  type: Number,
  required: true,
  validate: {
    validator: (v) => Number.isSafeInteger(v) && v > 0,
    message: 'must be a positive integer number of paise',
  },
};

const MUTATIONS = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'findOneAndDelete',
  'replaceOne',
  'deleteOne',
  'deleteMany',
];

export class ImmutableRecordError extends Error {
  constructor(model) {
    super(`${model} records are append-only and cannot be changed or deleted`);
    this.name = 'ImmutableRecordError';
  }
}

function appendOnly(schema, model) {
  for (const op of MUTATIONS) {
    schema.pre(op, { document: true, query: true }, () => {
      throw new ImmutableRecordError(model);
    });
  }
  schema.pre('save', function rejectResave() {
    if (!this.isNew) throw new ImmutableRecordError(model);
  });
}

const journalSchema = new mongoose.Schema(
  {
    // Human-facing reference, e.g. "NXT7KQ2M9ZP4D".
    reference: { type: String, required: true, match: /^NXT[0-9A-Z]{10}$/ },
    type: { type: String, required: true, enum: JOURNAL_TYPES },
    currency: { type: String, required: true, enum: SUPPORTED_CURRENCIES },
    amountPaise: positivePaise,
    description: { type: String, default: '', maxlength: 140 },
    // Who caused it: the customer (transfer), the admin (deposit, reversal), or null (system).
    initiatedByUserId: { type: mongoose.Schema.Types.ObjectId, default: null },
    // The debited and credited account (all journals here are two-line).
    fromAccountId: { type: mongoose.Schema.Types.ObjectId, required: true },
    toAccountId: { type: mongoose.Schema.Types.ObjectId, required: true },
    reversalOfJournalId: { type: mongoose.Schema.Types.ObjectId, default: null },
    lineCount: { type: Number, required: true, min: 2 },
    postedAt: { type: Date, required: true },
  },
  { collection: 'journals', strict: 'throw', versionKey: false },
);

journalSchema.index({ reference: 1 }, { unique: true, name: 'uniq_reference' });
journalSchema.index({ postedAt: -1, _id: -1 }, { name: 'by_time' });
journalSchema.index({ fromAccountId: 1, postedAt: -1 }, { name: 'by_from_account' });
journalSchema.index({ toAccountId: 1, postedAt: -1 }, { name: 'by_to_account' });
journalSchema.index(
  { reversalOfJournalId: 1 },
  {
    unique: true,
    name: 'uniq_reversal',
    partialFilterExpression: { reversalOfJournalId: { $type: 'objectId' } },
  },
);
appendOnly(journalSchema, 'Journal');

const ledgerEntrySchema = new mongoose.Schema(
  {
    journalId: { type: mongoose.Schema.Types.ObjectId, required: true },
    lineNo: { type: Number, required: true, min: 1 },
    accountId: { type: mongoose.Schema.Types.ObjectId, required: true },
    side: { type: String, required: true, enum: ENTRY_SIDES },
    amountPaise: positivePaise,
    currency: { type: String, required: true, enum: SUPPORTED_CURRENCIES },
    // The account's balance immediately after this line (statement running balance).
    balanceAfterPaise: {
      type: Number,
      required: true,
      validate: { validator: Number.isSafeInteger, message: 'must be integer paise' },
    },
    // The other account of the journal, for statements.
    counterpartyAccountId: { type: mongoose.Schema.Types.ObjectId, required: true },
    postedAt: { type: Date, required: true },
  },
  { collection: 'ledger_entries', strict: 'throw', versionKey: false },
);

ledgerEntrySchema.index({ accountId: 1, postedAt: -1, _id: -1 }, { name: 'by_account_time' });
ledgerEntrySchema.index({ journalId: 1, lineNo: 1 }, { unique: true, name: 'uniq_journal_line' });
appendOnly(ledgerEntrySchema, 'LedgerEntry');

export const Journal = mongoose.models.Journal ?? mongoose.model('Journal', journalSchema);
export const LedgerEntry =
  mongoose.models.LedgerEntry ?? mongoose.model('LedgerEntry', ledgerEntrySchema);
