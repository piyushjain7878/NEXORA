// users: identity and role. Credentials live in a separate collection (user_credentials) so that
// no query for a user can ever load a password hash by accident.
import mongoose from 'mongoose';
import { ALL_ROLES, ROLES } from '../roles.js';

export const USER_STATUSES = Object.freeze(['active', 'disabled']);

const userSchema = new mongoose.Schema(
  {
    // As entered (trimmed), for display.
    email: { type: String, required: true, trim: true, maxlength: 254 },
    // Lowercased canonical form: the unique login key.
    emailNormalized: { type: String, required: true, maxlength: 254 },
    fullName: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
    role: { type: String, required: true, enum: ALL_ROLES, default: ROLES.CUSTOMER },
    status: { type: String, required: true, enum: USER_STATUSES, default: 'active' },
    // Set from the injected clock, never by the database (see lib/clock.js).
    createdAt: { type: Date, required: true },
    updatedAt: { type: Date, required: true },
  },
  { collection: 'users', strict: 'throw', versionKey: false },
);

userSchema.index({ emailNormalized: 1 }, { unique: true, name: 'uniq_email' });
userSchema.index({ role: 1 }, { name: 'by_role' });

export const User = mongoose.models.User ?? mongoose.model('User', userSchema);
