// Express application factory.
//
// createApp() builds the app without listening or connecting to anything, so tests can drive it
// in-process with Supertest and inject their own dependencies (logger, readiness checks).
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { safeErrorSerializer } from './lib/logger.js';
import { errorHandler } from './middleware/errorHandler.js';
import { notFound } from './middleware/notFound.js';
import { REQUEST_ID_HEADER, requestId } from './middleware/requestId.js';
import { healthRoutes } from './modules/health/health.routes.js';

export const API_PREFIX = '/api/v1';
export const JSON_BODY_LIMIT = '100kb';

function logLevelFor(_req, res, err) {
  if (err || res.statusCode >= 500) return 'error';
  if (res.statusCode >= 400) return 'warn';
  return 'info';
}

/**
 * @param {object} deps
 * @param {ReturnType<import('./config/env.js').loadEnv>} deps.config
 * @param {import('pino').Logger} deps.logger
 * @param {Record<string, () => Promise<boolean> | boolean>} [deps.readinessChecks]
 *   named dependency checks for GET /health/ready (e.g. { database: isDatabaseReady })
 * @param {number} [deps.checkTimeoutMs] per-check timeout for readiness
 * @param {(router: import('express').Router) => void} [deps.extendRoutes]
 *   test seam: mount extra routes under /api/v1 before the 404 handler
 */
export function createApp({ config, logger, readinessChecks, checkTimeoutMs, extendRoutes }) {
  if (!config || !logger) throw new TypeError('createApp requires config and logger');

  const app = express();

  // Hardening of Express itself.
  app.disable('x-powered-by');
  // "simple" (Node querystring) never builds nested objects, so ?amount[$gt]=0 arrives as the
  // literal key "amount[$gt]" — one of the layers against NoSQL operator injection.
  app.set('query parser', 'simple');
  // Not behind a proxy yet. Must be configured deliberately before rate limiting relies on req.ip.
  app.set('trust proxy', false);

  // Correlation ID first, so every later log line and response (including CORS preflights and
  // errors) carries it.
  app.use(requestId());
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => req.id,
      customLogLevel: logLevelFor,
      // pino-http replaces the logger's error serializer with its own unless one is given here;
      // without this, errors logged via req.log would bypass secret scrubbing.
      serializers: { err: safeErrorSerializer },
    }),
  );

  app.use(helmet());
  app.use(
    cors({
      origin: [...config.clientOrigins],
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', REQUEST_ID_HEADER],
      exposedHeaders: [REQUEST_ID_HEADER],
      maxAge: 600,
    }),
  );

  app.use(express.json({ limit: JSON_BODY_LIMIT, strict: true }));
  app.use(cookieParser());

  const api = express.Router();
  api.use('/health', healthRoutes({ readinessChecks, checkTimeoutMs }));
  extendRoutes?.(api);
  app.use(API_PREFIX, api);

  app.use(notFound());
  app.use(errorHandler({ logger }));

  return app;
}
