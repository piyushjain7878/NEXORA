// auth_throttles: shared brute-force state (docs/api/auth.md section 1). Stored in MongoDB because
// Redis is not available; every API instance sees the same counters.
//
// _id is "<scope>:<HMAC-SHA256 hex>" of the subject (normalised email, email + device ID, or
// client IP), so the collection never contains an email address or an IP in clear.
import mongoose from 'mongoose';

export const THROTTLE_SCOPES = Object.freeze({
  LOGIN_EMAIL: 'login_email', // key A: email, unrecognised device
  LOGIN_DEVICE: 'login_device', // key B: email + recognised device
  LOGIN_IP: 'login_ip', // key C: client IP across all emails
  REGISTER_IP: 'register_ip', // registrations per IP per rolling hour
});

const authThrottleSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true, match: /^[a-z_]+:[0-9a-f]{64}$/ },
    scope: { type: String, required: true, enum: Object.values(THROTTLE_SCOPES) },
    // Consecutive failures since the last reset or decay (login scopes).
    failures: { type: Number, required: true, min: 0, default: 0 },
    lastFailureAt: { type: Date, default: null },
    // Request times inside the rolling window (registration scope).
    hits: { type: [Date], default: [] },
    // Short lease that admits concurrent attempts on one key one at a time.
    leaseId: { type: String, default: null },
    leaseUntil: { type: Date, default: null },
    updatedAt: { type: Date, required: true },
  },
  { collection: 'auth_throttles', strict: 'throw', versionKey: false },
);

export const AuthThrottle =
  mongoose.models.AuthThrottle ?? mongoose.model('AuthThrottle', authThrottleSchema);
