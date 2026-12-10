import { useEffect, useState } from 'react';
import { apiGet } from '../lib/api.js';

const CHECKING = { phase: 'checking' };

function isAbort(err) {
  return err?.name === 'AbortError';
}

/** Liveness first; readiness (database) only if the API itself answers. */
async function checkSystem(signal) {
  try {
    await apiGet('/health', { signal });
  } catch (err) {
    if (isAbort(err)) throw err;
    return { phase: 'done', api: 'unreachable', database: 'unknown' };
  }
  try {
    await apiGet('/health/ready', { signal });
    return { phase: 'done', api: 'healthy', database: 'connected' };
  } catch (err) {
    if (isAbort(err)) throw err;
    return { phase: 'done', api: 'healthy', database: 'unavailable' };
  }
}

const TONE = {
  healthy: 'bg-positive',
  connected: 'bg-positive',
  unavailable: 'bg-warning',
  unreachable: 'bg-negative',
  unknown: 'bg-ink-muted',
};

function Indicator({ label, value }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden="true" className={`size-2 rounded-full ${TONE[value]}`} />
      <span>
        <span className="font-medium">{label}:</span> {value}
      </span>
    </span>
  );
}

export function HealthStatus() {
  const [status, setStatus] = useState(CHECKING);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    checkSystem(controller.signal).then(setStatus, () => {
      // Only an aborted check (unmount or retry) rejects; nothing to do.
    });
    return () => controller.abort();
  }, [attempt]);

  function retry() {
    setStatus(CHECKING);
    setAttempt((n) => n + 1);
  }

  const allGood = status.api === 'healthy' && status.database === 'connected';

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-line bg-surface px-4 py-3 text-sm text-ink"
    >
      {status.phase === 'checking' ? (
        <>
          <span className="sr-only">Checking system status…</span>
          <span aria-hidden="true" className="h-4 w-28 animate-pulse rounded bg-line" />
          <span aria-hidden="true" className="h-4 w-32 animate-pulse rounded bg-line" />
        </>
      ) : (
        <>
          <Indicator label="API" value={status.api} />
          <span aria-hidden="true" className="text-ink-muted">
            ·
          </span>
          <Indicator label="DB" value={status.database} />
          {!allGood && (
            <button
              type="button"
              onClick={retry}
              className="ml-auto rounded-md border border-line px-3 py-1 font-medium text-brand-700 hover:bg-brand-50"
            >
              Check again
            </button>
          )}
        </>
      )}
    </div>
  );
}
