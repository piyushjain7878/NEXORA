// React binding for the session manager, plus the inactivity auto-lock.
//
// Activity = pointer, keyboard, touch or wheel input in ANY open tab (tabs share it). While the
// user is active the server is told at most once a minute (POST /auth/activity). After 15 minutes
// with no activity in any tab, the session is locked (POST /auth/lock) and every tab shows the lock
// screen. The server applies the same 15-minute rule on its own.
import { createContext, use, useEffect, useSyncExternalStore } from 'react';
import { createSessionManager, INACTIVITY_LOCK_MS } from '../lib/session.js';

const SessionContext = createContext(null);

// One manager per page: tokens live in this module's memory only.
const manager = createSessionManager();
// Restore once per page load (StrictMode runs effects twice in development).
let restoreStarted = false;

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
const SHARE_EVERY_MS = 5_000;
const CHECK_EVERY_MS = 15_000;

function useInactivityLock(status) {
  useEffect(() => {
    if (status !== 'authenticated') return undefined;
    let lastActivity = Date.now();
    let lastShared = 0;

    const onLocalActivity = () => {
      const now = Date.now();
      lastActivity = now;
      if (now - lastShared > SHARE_EVERY_MS) {
        lastShared = now;
        manager.shareActivity(now);
      }
      manager.reportActivity();
    };
    const offRemote = manager.onActivity((at) => {
      lastActivity = Math.max(lastActivity, at);
    });
    const check = () => {
      if (Date.now() - lastActivity >= INACTIVITY_LOCK_MS) manager.lock();
    };

    for (const type of ACTIVITY_EVENTS) {
      window.addEventListener(type, onLocalActivity, { passive: true });
    }
    document.addEventListener('visibilitychange', check);
    const timer = setInterval(check, CHECK_EVERY_MS);
    return () => {
      for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, onLocalActivity);
      document.removeEventListener('visibilitychange', check);
      clearInterval(timer);
      offRemote();
    };
  }, [status]);
}

export function SessionProvider({ children }) {
  const state = useSyncExternalStore(manager.subscribe, manager.getState);
  useEffect(() => {
    if (restoreStarted) return;
    restoreStarted = true;
    manager.restore();
  }, []);

  useInactivityLock(state.status);

  return <SessionContext value={{ state, session: manager }}>{children}</SessionContext>;
}

/** { state: { status, user, session, reason }, session: manager } */
export function useSession() {
  const value = use(SessionContext);
  if (!value) throw new Error('useSession must be used inside <SessionProvider>');
  return value;
}
