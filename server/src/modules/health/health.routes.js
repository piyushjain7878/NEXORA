// Health endpoints.
//
//   GET /api/v1/health        liveness  — the process is up and serving HTTP. No dependencies.
//   GET /api/v1/health/ready  readiness — every dependency check passes (e.g. the database).
//
// Responses carry only up/down per check: no versions, hostnames or error text, which would help
// an attacker fingerprint the deployment.
import { Router } from 'express';
import { AppError } from '../../lib/errors.js';
import { ok } from '../../lib/response.js';

const DEFAULT_CHECK_TIMEOUT_MS = 2000;

async function runCheck(check, timeoutMs) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    const result = await Promise.race([Promise.resolve().then(check), timeout]);
    return result === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {{ readinessChecks?: Record<string, () => Promise<boolean> | boolean>, checkTimeoutMs?: number }} [options]
 */
export function healthRoutes({
  readinessChecks = {},
  checkTimeoutMs = DEFAULT_CHECK_TIMEOUT_MS,
} = {}) {
  const router = Router();

  router.get('/', (_req, res) => {
    ok(res, { status: 'ok', timestamp: new Date().toISOString() });
  });

  router.get('/ready', async (_req, res) => {
    const names = Object.keys(readinessChecks);
    const outcomes = await Promise.all(
      names.map((name) => runCheck(readinessChecks[name], checkTimeoutMs)),
    );
    const checks = Object.fromEntries(names.map((name, i) => [name, outcomes[i] ? 'up' : 'down']));

    if (outcomes.every(Boolean)) {
      ok(res, { status: 'ready', checks });
      return;
    }
    throw new AppError('SERVICE_UNAVAILABLE', 'Service is not ready', { details: { checks } });
  });

  return router;
}
