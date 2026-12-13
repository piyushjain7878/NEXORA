// Data fetching through the session (bearer token, refresh, lock and expiry handling built in).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSession } from './SessionProvider.jsx';

/**
 * Load `path` (GET) and return { data, meta, error, loading, reload }. `path` null = do not load.
 * While a new request runs, the previous data stays visible (loading = true). A response that
 * belongs to an older request is ignored.
 */
export function useApiResource(path) {
  const { session } = useSession();
  const [version, setVersion] = useState(0);
  const requestKey = path ? `${path}#${version}` : null;
  const [result, setResult] = useState({ key: null, data: null, meta: null, error: null });

  useEffect(() => {
    if (!path) return undefined;
    let active = true;
    const controller = new AbortController();
    session.authorized(path, { method: 'GET', signal: controller.signal }).then(
      ({ data, meta }) => {
        if (active) setResult({ key: requestKey, data, meta, error: null });
      },
      (error) => {
        if (!active || error?.name === 'AbortError') return;
        setResult((previous) => ({ ...previous, key: requestKey, error }));
      },
    );
    return () => {
      active = false;
      controller.abort();
    };
  }, [path, requestKey, session]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return {
    data: result.data,
    meta: result.meta,
    error: result.key === requestKey ? result.error : null,
    loading: Boolean(requestKey) && result.key !== requestKey,
    reload,
  };
}

/**
 * Run a mutation once at a time: repeated clicks while one is running are ignored.
 * @returns {[run: (...args) => Promise, state: { pending, error }, reset: () => void]}
 */
export function useMutation(fn) {
  const [state, setState] = useState({ pending: false, error: null });
  const running = useRef(false);
  const run = useCallback(
    async (...args) => {
      if (running.current) return undefined;
      running.current = true;
      setState({ pending: true, error: null });
      try {
        const value = await fn(...args);
        setState({ pending: false, error: null });
        return value;
      } catch (error) {
        setState({ pending: false, error });
        throw error;
      } finally {
        running.current = false;
      }
    },
    [fn],
  );
  const reset = useCallback(() => setState({ pending: false, error: null }), []);
  return [run, state, reset];
}
