// security_events: the append-only security audit log (docs/api/auth.md section 7).
//
// The application only ever inserts. Every Mongoose update and delete path on this model throws,
// so a bug elsewhere cannot rewrite history through the model. (Database-level immutability would
// need a restricted database user; see docs/limitations.md.)
import mongoose from 'mongoose';

export const SECURITY_EVENT_TYPES = Object.freeze([
  'register',
  'login_success',
  'login_failure',
  'login_throttled',
  'suspicious_login',
  'token_rotated',
  'refresh_failure',
  'refresh_race',
  'refresh_token_reuse',
  'logout',
  'logout_all',
  'session_revoked',
  'admin_sessions_revoked',
  'session_locked',
  'session_unlocked',
  'unlock_failure',
  'step_up_success',
  'step_up_failure',
  'password_changed',
  'password_change_failure',
  'authz_denied',
  'csrf_rejected',
  'admin_bootstrap',
  // Sprint B: privileged money and account actions by staff.
  'account_status_changed',
  'admin_deposit',
  'admin_reversal',
  'risk_flag_reviewed',
]);

export const EVENT_OUTCOMES = Object.freeze(['success', 'failure', 'blocked']);
export const EVENT_SEVERITIES = Object.freeze(['info', 'warning', 'high']);

const securityEventSchema = new mongoose.Schema(
  {
    type: { type: String, required: true, enum: SECURITY_EVENT_TYPES },
    outcome: { type: String, required: true, enum: EVENT_OUTCOMES },
    severity: { type: String, required: true, enum: EVENT_SEVERITIES },
    userId: { type: mongoose.Schema.Types.ObjectId, default: null, ref: 'User' },
    sessionId: { type: String, default: null },
    requestId: { type: String, default: null },
    at: { type: Date, required: true },
    // Keyed hash of the client IP; never the IP itself.
    ipHash: { type: String, default: null },
    userAgent: { type: String, maxlength: 200, default: null },
    // Event-specific, non-secret facts. The audit service filters what goes in here.
    details: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
  },
  { collection: 'security_events', strict: 'throw', versionKey: false, minimize: false },
);

securityEventSchema.index({ at: -1 }, { name: 'newest' });
securityEventSchema.index({ type: 1, at: -1 }, { name: 'by_type_newest' });
securityEventSchema.index({ userId: 1, at: -1 }, { name: 'by_user_newest' });
securityEventSchema.index({ sessionId: 1, at: -1 }, { name: 'by_session_newest' });

function appendOnly() {
  throw new Error('security_events is append-only: updates and deletes are not allowed');
}

securityEventSchema.pre(
  [
    'updateOne',
    'updateMany',
    'findOneAndUpdate',
    'replaceOne',
    'findOneAndReplace',
    'deleteOne',
    'deleteMany',
    'findOneAndDelete',
  ],
  appendOnly,
);
securityEventSchema.pre('save', function rejectResave() {
  if (!this.isNew) appendOnly();
});
securityEventSchema.pre('deleteOne', { document: true, query: false }, appendOnly);
securityEventSchema.pre('bulkWrite', appendOnly);

export const SecurityEvent =
  mongoose.models.SecurityEvent ?? mongoose.model('SecurityEvent', securityEventSchema);
