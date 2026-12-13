// Browser session manager (docs/api/auth.md sections 3, 4 and ADR 0006).
//
// Token storage:
//   * The access token lives ONLY in this module's memory. It is never written to localStorage,
//     sessionStorage, IndexedDB or a cookie readable by scripts. A reload drops it; the session is
//     restored through POST /auth/refresh, which uses the HttpOnly nexora_rt cookie.
//
// Refresh coordination (the contract's "frontend coordination"):
//   * within a tab, refreshes are single-flight (one promise shared by every caller);
//   * across tabs, a Web Lock ("nexora-refresh") serialises them where the browser supports it;
//   * on 409 REFRESH_CONFLICT the client waits briefly and retries ONCE (the winner's cookie is
//     then in the jar).
//
// Tabs also share session events over a BroadcastChannel: sign-out, lock, unlock, sign-in and
// user activity, so every tab shows the same state and none locks while another is in use.
import { ApiError, apiRequest, jsonBody } from './api.js';

export const CLIENT_HEADERS = Object.freeze({ 'X-Nexora-Client': 'web' });
export const ACTIVITY_REPORT_INTERVAL_MS = 60_000;
export const INACTIVITY_LOCK_MS = 15 * 60_000;
const REFRESH_MARGIN_MS = 15_000;
const CHANNEL_NAME = 'nexora-session';
const LOCK_NAME = 'nexora-refresh';

const defaultChannel = () =>
  typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL_NAME);

/**
 * @param {object} [deps] injectable for tests
 */
export function createSessionManager({
  request = apiRequest,
  locks = globalThis.navigator?.locks,
  channel = defaultChannel(),
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  conflictRetryDelayMs = 300,
} = {}) {
  let accessToken = null;
  let accessTokenExpiresAt = 0;
  let refreshInFlight = null;
  let lastActivityReport = 0;
  let state = { status: 'loading', user: null, session: null, reason: null };
  const listeners = new Set();
  const activityListeners = new Set();

  function setState(next) {
    state = { ...state, ...next };
    for (const listener of listeners) listener(state);
  }

  function broadcast(type, extra = {}) {
    try {
      channel?.postMessage({ type, ...extra });
    } catch {
      // A closed channel must never break the session itself.
    }
  }

  function applyToken(data) {
    accessToken = data.accessToken;
    accessTokenExpiresAt = Date.parse(data.accessTokenExpiresAt);
  }

  function clearToken() {
    accessToken = null;
    accessTokenExpiresAt = 0;
  }

  /** The session ended (expired, revoked, signed out): forget everything. */
  function endSession(reason) {
    clearToken();
    setState({ status: 'anonymous', user: null, session: null, reason });
  }

  function markLocked() {
    clearToken();
    setState({ status: 'locked', reason: null });
  }

  function cookieRequest(path, body) {
    return request(path, jsonBody('POST', body, CLIENT_HEADERS));
  }

  async function refreshWithRetry() {
    try {
      return (await cookieRequest('/auth/refresh')).data;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'REFRESH_CONFLICT') {
        await sleep(conflictRetryDelayMs);
        return (await cookieRequest('/auth/refresh')).data;
      }
      throw err;
    }
  }

  /** Get a new access token. Concurrent callers in this tab share one request. */
  function refresh() {
    if (!refreshInFlight) {
      const run = () => refreshWithRetry();
      const attempt = locks?.request ? locks.request(LOCK_NAME, run) : run();
      refreshInFlight = attempt
        .then((data) => {
          applyToken(data);
          return true;
        })
        .catch((err) => {
          if (err instanceof ApiError && err.code === 'SESSION_LOCKED') markLocked();
          else if (err instanceof ApiError && err.status === 401) {
            // "Expired" only if there was a session to lose (not on a first visit).
            const hadSession = state.status === 'authenticated' || state.status === 'locked';
            endSession(hadSession ? 'expired' : null);
          }
          throw err;
        })
        .finally(() => {
          refreshInFlight = null;
        });
    }
    return refreshInFlight;
  }

  /**
   * A bearer-authenticated API call. Refreshes first when the token is missing or about to
   * expire; on 401 UNAUTHENTICATED refreshes once and retries once (the request was refused before
   * it ran, so a retry is safe).
   */
  async function authorized(path, init = {}, retried = false) {
    // Locked and not yet unlocked (unlock/restore obtain a new token before calling this).
    if (state.status === 'locked' && !accessToken) {
      throw new ApiError({ status: 401, code: 'SESSION_LOCKED', message: 'Session is locked.' });
    }
    if (!accessToken || accessTokenExpiresAt - now() < REFRESH_MARGIN_MS) await refresh();
    try {
      return await request(path, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${accessToken}` },
      });
    } catch (err) {
      // Only these 401s are about the token or session. Any other 401 (INVALID_CREDENTIALS from a
      // wrong password at step-up or password change) is an answer to the request itself: it is
      // passed to the caller and never retried, so a password is never sent twice.
      if (err instanceof ApiError && err.status === 401 && err.code !== 'INVALID_CREDENTIALS') {
        if (err.code === 'SESSION_LOCKED') {
          markLocked();
        } else if (!retried) {
          clearToken();
          await refresh();
          return authorized(path, init, true);
        } else {
          endSession('expired');
        }
      }
      throw err;
    }
  }

  async function loadProfile() {
    const { data } = await authorized('/auth/me');
    setState({ status: 'authenticated', user: data.user, session: data.session, reason: null });
    return data;
  }

  /** Restore a session after a reload (or when another tab changed it). */
  async function restore() {
    clearToken();
    try {
      await refresh();
      await loadProfile();
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.code === 'NETWORK_ERROR' || err.status >= 500) {
        setState({ status: 'unavailable', reason: 'network' });
      } else if (state.status === 'loading') {
        setState({ status: 'anonymous', reason: null });
      }
    }
  }

  async function login({ email, password }) {
    const { data } = await request('/auth/login', jsonBody('POST', { email, password }));
    applyToken(data);
    const profile = await loadProfile();
    broadcast('login');
    return profile;
  }

  async function register({ email, fullName, password }) {
    return (await request('/auth/register', jsonBody('POST', { email, fullName, password }))).data;
  }

  async function logout() {
    try {
      await cookieRequest('/auth/logout');
    } finally {
      endSession('signed_out');
      broadcast('logout');
    }
  }

  async function logoutAll() {
    await authorized('/auth/logout-all', jsonBody('POST'));
    endSession('signed_out_everywhere');
    broadcast('logout');
  }

  async function lock() {
    markLocked();
    broadcast('locked');
    try {
      await cookieRequest('/auth/lock');
    } catch {
      // The local lock stands; the server also locks on its own after 15 minutes of inactivity.
    }
  }

  async function unlock(password) {
    try {
      const { data } = await cookieRequest('/auth/unlock', { password });
      applyToken(data);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') endSession('expired');
      throw err;
    }
    await loadProfile();
    broadcast('unlocked');
  }

  /** Confirm the password again before a protected operation (single-use, 5 minutes). */
  async function stepUp(password) {
    return (await authorized('/auth/step-up', jsonBody('POST', { password }))).data;
  }

  /** Report user activity to the server, at most once a minute. */
  async function reportActivity() {
    if (state.status !== 'authenticated') return;
    if (now() - lastActivityReport < ACTIVITY_REPORT_INTERVAL_MS) return;
    lastActivityReport = now();
    try {
      await authorized('/auth/activity', jsonBody('POST'));
    } catch {
      // Locking/expiry is handled by authorized(); a failed report needs no further action.
    }
  }

  function noteActivity(at = now()) {
    for (const listener of activityListeners) listener(at);
  }

  if (channel) {
    channel.onmessage = (event) => {
      const message = event?.data ?? {};
      switch (message.type) {
        case 'logout':
          endSession('signed_out');
          break;
        case 'locked':
          if (state.status === 'authenticated') markLocked();
          break;
        case 'unlocked':
        case 'login':
          restore();
          break;
        case 'activity':
          noteActivity(message.at);
          break;
        default:
          break;
      }
    };
  }

  return Object.freeze({
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onActivity(listener) {
      activityListeners.add(listener);
      return () => activityListeners.delete(listener);
    },
    shareActivity(at = now()) {
      broadcast('activity', { at });
    },
    restore,
    login,
    register,
    logout,
    logoutAll,
    lock,
    unlock,
    stepUp,
    reportActivity,
    authorized,
    loadProfile,
  });
}
