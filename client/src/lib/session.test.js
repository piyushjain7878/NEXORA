// Session manager behaviour against a scripted fake API. Run with `npm test -w client`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { ApiError } from './api.js';
import { createSessionManager } from './session.js';

const NOW = Date.parse('2027-01-01T00:00:00Z');
const token = (n) => ({
  accessToken: `token-${n}`,
  accessTokenExpiresAt: new Date(NOW + 300_000).toISOString(),
});
const apiError = (status, code) => new ApiError({ status, code, message: code });
const ME = {
  user: { id: 'u1', email: 'a@example.com', fullName: 'A B', role: 'CUSTOMER', permissions: [] },
  session: { id: 's1' },
};

/** A fake `request` that answers by path from a list of scripted handlers. */
function fakeApi(routes) {
  const calls = [];
  const request = async (path, init = {}) => {
    calls.push({ path, init });
    const handler = routes[path];
    if (!handler) throw new Error(`unexpected request ${path}`);
    return handler(init, calls);
  };
  return { request, calls };
}

const manager = (request, extra = {}) =>
  createSessionManager({
    request,
    channel: null,
    locks: null,
    now: () => NOW,
    sleep: async () => {},
    ...extra,
  });

describe('session manager', () => {
  it('restores a session through the refresh cookie and loads the profile', async () => {
    let refreshes = 0;
    const api = fakeApi({
      '/auth/refresh': async () => ({ data: token(++refreshes) }),
      '/auth/me': async (init) => {
        assert.equal(init.headers.Authorization, 'Bearer token-1');
        return { data: ME };
      },
    });
    const session = manager(api.request);
    await session.restore();
    assert.equal(session.getState().status, 'authenticated');
    assert.equal(session.getState().user.email, 'a@example.com');
    const refreshCall = api.calls.find((c) => c.path === '/auth/refresh');
    assert.equal(refreshCall.init.headers['X-Nexora-Client'], 'web');
  });

  it('is single-flight: concurrent calls share one refresh', async () => {
    let refreshes = 0;
    const api = fakeApi({
      '/auth/refresh': async () => {
        refreshes += 1;
        await new Promise((r) => setTimeout(r, 5));
        return { data: token(refreshes) };
      },
      '/accounts': async () => ({ data: [] }),
    });
    const session = manager(api.request);
    await Promise.all(Array.from({ length: 5 }, () => session.authorized('/accounts')));
    assert.equal(refreshes, 1);
  });

  it('a wrong password at step-up is reported once and keeps the session (regression D1)', async () => {
    // 401 INVALID_CREDENTIALS is an answer about the password, not about the token: it must not
    // trigger refresh-and-retry (which resent the password and then ended the session).
    let stepUps = 0;
    const api = fakeApi({
      '/auth/refresh': async () => ({ data: token(1) }),
      '/auth/me': async () => ({ data: ME }),
      '/auth/step-up': async () => {
        stepUps += 1;
        throw apiError(401, 'INVALID_CREDENTIALS');
      },
    });
    const session = manager(api.request);
    await session.restore();
    await assert.rejects(session.stepUp('wrong'), { code: 'INVALID_CREDENTIALS' });
    assert.equal(stepUps, 1, 'the password must be sent once');
    assert.equal(api.calls.filter((c) => c.path === '/auth/refresh').length, 1);
    assert.equal(session.getState().status, 'authenticated');
  });

  it('serialises refreshes through a Web Lock when available', async () => {
    const lockNames = [];
    const locks = { request: async (name, fn) => (lockNames.push(name), fn()) };
    const api = fakeApi({
      '/auth/refresh': async () => ({ data: token(1) }),
      '/accounts': async () => ({ data: [] }),
    });
    const session = manager(api.request, { locks });
    await session.authorized('/accounts');
    assert.deepEqual(lockNames, ['nexora-refresh']);
  });

  it('retries a 409 refresh conflict exactly once', async () => {
    let attempts = 0;
    const api = fakeApi({
      '/auth/refresh': async () => {
        attempts += 1;
        if (attempts === 1) throw apiError(409, 'REFRESH_CONFLICT');
        return { data: token(attempts) };
      },
      '/accounts': async () => ({ data: [] }),
    });
    const session = manager(api.request);
    await session.authorized('/accounts');
    assert.equal(attempts, 2);

    let conflicts = 0;
    const always409 = fakeApi({
      '/auth/refresh': async () => {
        conflicts += 1;
        throw apiError(409, 'REFRESH_CONFLICT');
      },
    });
    await assert.rejects(manager(always409.request).authorized('/x'), { code: 'REFRESH_CONFLICT' });
    assert.equal(conflicts, 2); // one retry, not a loop
  });

  it('refreshes once and retries once when the access token is rejected', async () => {
    let refreshes = 0;
    let accountCalls = 0;
    const api = fakeApi({
      '/auth/refresh': async () => ({ data: token(++refreshes) }),
      '/accounts': async (init) => {
        accountCalls += 1;
        if (init.headers.Authorization === 'Bearer token-1') throw apiError(401, 'UNAUTHENTICATED');
        return { data: ['ok'] };
      },
    });
    const session = manager(api.request);
    const result = await session.authorized('/accounts');
    assert.deepEqual(result.data, ['ok']);
    assert.equal(refreshes, 2);
    assert.equal(accountCalls, 2);
  });

  it('ends the session when the refresh cookie is no longer valid (revoked/expired)', async () => {
    const api = fakeApi({
      '/auth/refresh': async (_init, calls) => {
        if (calls.filter((c) => c.path === '/auth/refresh').length === 1) return { data: token(1) };
        throw apiError(401, 'UNAUTHENTICATED');
      },
      '/auth/me': async () => ({ data: ME }),
      '/accounts': async () => {
        throw apiError(401, 'UNAUTHENTICATED'); // e.g. the session was revoked elsewhere
      },
    });
    const session = manager(api.request);
    await session.restore();
    await assert.rejects(session.authorized('/accounts'), { status: 401 });
    assert.equal(session.getState().status, 'anonymous');
    assert.equal(session.getState().reason, 'expired');
  });

  it('treats a first visit without a cookie as signed out, not expired', async () => {
    const api = fakeApi({
      '/auth/refresh': async () => {
        throw apiError(401, 'UNAUTHENTICATED');
      },
    });
    const session = manager(api.request);
    await session.restore();
    assert.deepEqual(
      { status: session.getState().status, reason: session.getState().reason },
      { status: 'anonymous', reason: null },
    );
  });

  it('switches to the lock screen on SESSION_LOCKED and unlocks with the password', async () => {
    const api = fakeApi({
      '/auth/refresh': async () => ({ data: token(1) }),
      '/auth/me': async () => ({ data: ME }),
      '/accounts': async () => {
        throw apiError(401, 'SESSION_LOCKED');
      },
      '/auth/unlock': async (init) => {
        assert.equal(init.headers['X-Nexora-Client'], 'web');
        assert.deepEqual(JSON.parse(init.body), { password: 'correct horse battery' });
        return { data: token(2) };
      },
    });
    const session = manager(api.request);
    await session.restore();
    await assert.rejects(session.authorized('/accounts'), { code: 'SESSION_LOCKED' });
    assert.equal(session.getState().status, 'locked');
    await assert.rejects(session.authorized('/anything'), { code: 'SESSION_LOCKED' });
    await session.unlock('correct horse battery');
    assert.equal(session.getState().status, 'authenticated');
  });

  it('reports activity at most once a minute', async () => {
    let clock = NOW;
    let reports = 0;
    const api = fakeApi({
      '/auth/refresh': async () => ({ data: token(1) }),
      '/auth/me': async () => ({ data: ME }),
      '/auth/activity': async () => ((reports += 1), { data: null }),
    });
    const session = manager(api.request, { now: () => clock });
    await session.restore();
    await session.reportActivity();
    await session.reportActivity();
    clock += 59_999;
    await session.reportActivity();
    clock += 1;
    await session.reportActivity();
    assert.equal(reports, 2);
  });

  it('shares sign-out with other tabs', async () => {
    const posted = [];
    const channel = { postMessage: (m) => posted.push(m), onmessage: null };
    const api = fakeApi({ '/auth/logout': async () => ({ data: null }) });
    const session = manager(api.request, { channel });
    await session.logout();
    assert.deepEqual(posted, [{ type: 'logout' }]);
    channel.onmessage({ data: { type: 'logout' } });
    assert.equal(session.getState().status, 'anonymous');
  });

  it('never touches browser storage', () => {
    for (const file of ['session.js', 'api.js']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      assert.doesNotMatch(
        source,
        /\b(localStorage|sessionStorage|indexedDB)\s*[.[]|document\.cookie/,
      );
    }
  });
});
