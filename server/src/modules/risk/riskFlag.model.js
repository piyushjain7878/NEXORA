// risk_flags: one document per transfer that matched at least one risk rule (risk.rules.js).
// Written in the same transaction as the transfer, so a flag exists if and only if its transfer
// does. Staff can mark a flag reviewed; the assessment itself (score, level, reasons) never changes.
import mongoose from 'mongoose';
import { RISK_LEVELS } from './risk.rules.js';

export const RISK_FLAG_STATUSES = Object.freeze(['open', 'reviewed']);

const reasonSchema = new mongoose.Schema(
  { code: { type: String, required: true }, message: { type: String, required: true } },
  { _id: false, strict: 'throw' },
);

const riskFlagSchema = new mongoose.Schema(
  {
    journalId: { type: mongoose.Schema.Types.ObjectId, required: true },
    reference: { type: String, required: true },
    accountId: { type: mongoose.Schema.Types.ObjectId, required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, required: true },
    amountPaise: { type: Number, required: true },
    score: { type: Number, required: true, min: 0 },
    level: { type: String, required: true, enum: RISK_LEVELS },
    reasons: { type: [reasonSchema], required: true },
    status: { type: String, required: true, enum: RISK_FLAG_STATUSES, default: 'open' },
    reviewedByUserId: { type: mongoose.Schema.Types.ObjectId, default: null },
    reviewedAt: { type: Date, default: null },
    reviewNote: { type: String, default: '', maxlength: 200 },
    createdAt: { type: Date, required: true },
  },
  { collection: 'risk_flags', strict: 'throw', versionKey: false },
);

riskFlagSchema.index({ journalId: 1 }, { unique: true, name: 'uniq_journal' });
riskFlagSchema.index({ status: 1, createdAt: -1 }, { name: 'by_status_time' });

export const RiskFlag = mongoose.models.RiskFlag ?? mongoose.model('RiskFlag', riskFlagSchema);
