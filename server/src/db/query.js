// Shared MongoDB / Mongoose query helpers used across feature services.
import mongoose from 'mongoose';

/** Convert a validated 24-hex ID string or ObjectId into a Mongoose ObjectId. */
export const toObjectId = (id) => new mongoose.Types.ObjectId(String(id));

/**
 * Mark an internal `$in` filter trusted (required because `sanitizeFilter` is enabled globally
 * in `db/connection.js`). Callers should skip querying when `ids` is empty.
 */
export const inList = (ids) => mongoose.trusted({ $in: ids });

/** Escape RegExp metacharacters so user-provided prefixes stay literal in `$regex` filters. */
export const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
