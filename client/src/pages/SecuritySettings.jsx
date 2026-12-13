// Security settings for customers and staff: current session, active sessions, revocation,
// sign-out everywhere, and password change (step-up first, docs/api/auth.md 4.8–4.10).
import { useState } from 'react';
import { useSession } from '../auth/SessionProvider.jsx';
import { useApiResource, useMutation } from '../auth/useApi.js';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  DetailList,
  ErrorBanner,
  errorMessage,
  Field,
  LoadingBlock,
  Modal,
  Notice,
  PageHeader,
} from '../components/ui.jsx';
import { jsonBody } from '../lib/api.js';
import { formatDateTime } from '../lib/format.js';

function describeAgent(ua) {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
      ? 'Chrome'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Mac OS X/.test(ua)
      ? 'macOS'
      : /Android/.test(ua)
        ? 'Android'
        : /iPhone|iPad/.test(ua)
          ? 'iOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return os ? `${browser} on ${os}` : browser;
}

function Sessions() {
  const { session } = useSession();
  const sessions = useApiResource('/auth/sessions');
  const [notice, setNotice] = useState(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const list = sessions.data ?? [];
  const others = list.filter((s) => !s.current);

  const [revoke, revokeState] = useMutation((id) =>
    session.authorized(`/auth/sessions/${id}`, { method: 'DELETE' }),
  );
  const [revokeOthers, othersState] = useMutation(async () => {
    for (const s of others) {
      try {
        await session.authorized(`/auth/sessions/${s.id}`, { method: 'DELETE' });
      } catch (error) {
        if (error.status !== 404) throw error; // already ended elsewhere: fine
      }
    }
  });
  const [signOutEverywhere, everywhereState] = useMutation(() => session.logoutAll());

  return (
    <Card>
      <CardHeader
        title="Active sessions"
        description="Browsers and devices currently signed in to your account."
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={others.length === 0}
              loading={othersState.pending}
              onClick={() =>
                revokeOthers().then(
                  () => {
                    setNotice(
                      `Signed out ${others.length} other session${others.length === 1 ? '' : 's'}.`,
                    );
                    sessions.reload();
                  },
                  () => {},
                )
              }
            >
              Sign out other sessions
            </Button>
            <Button variant="dangerOutline" size="sm" onClick={() => setConfirmAll(true)}>
              Sign out everywhere
            </Button>
          </>
        }
      />
      <div className="space-y-3 p-5">
        {notice && <Notice tone="positive">{notice}</Notice>}
        <ErrorBanner
          error={sessions.error ?? revokeState.error ?? othersState.error}
          onRetry={sessions.reload}
        />
        {sessions.loading && !sessions.data ? (
          <LoadingBlock rows={2} />
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {list.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium text-ink">
                    {describeAgent(s.userAgent)}
                    {s.current && <Badge tone="brand">This session</Badge>}
                  </p>
                  <p className="text-xs text-ink-muted">
                    Signed in {formatDateTime(s.createdAt)} · last active{' '}
                    {formatDateTime(s.lastActiveAt)}
                  </p>
                </div>
                {!s.current && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={revokeState.pending}
                    onClick={() =>
                      revoke(s.id).then(
                        () => {
                          setNotice('Session signed out.');
                          sessions.reload();
                        },
                        () => {},
                      )
                    }
                  >
                    Sign out
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {confirmAll && (
        <Modal
          title="Sign out everywhere?"
          description="Every session, including this one, ends immediately. You will need to sign in again."
          onClose={() => setConfirmAll(false)}
          busy={everywhereState.pending}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirmAll(false)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                loading={everywhereState.pending}
                onClick={() => signOutEverywhere().catch(() => {})}
              >
                Sign out everywhere
              </Button>
            </>
          }
        >
          <ErrorBanner error={everywhereState.error} />
        </Modal>
      )}
    </Card>
  );
}

function PasswordChange() {
  const { session } = useSession();
  const [form, setForm] = useState({ current: '', next: '', confirm: '' });
  const [done, setDone] = useState(false);
  const [change, { pending, error }, reset] = useMutation(async () => {
    // Step-up with the current password, then use the single-use grant immediately.
    await session.stepUp(form.current);
    await session.authorized(
      '/auth/password',
      jsonBody('POST', { currentPassword: form.current, newPassword: form.next }),
    );
  });
  const mismatch = form.confirm && form.confirm !== form.next;

  async function submit(event) {
    event.preventDefault();
    if (mismatch || !form.current || !form.next) return;
    try {
      await change();
      setForm({ current: '', next: '', confirm: '' });
      setDone(true);
    } catch {
      // shown below
    }
  }

  const currentError =
    error?.code === 'INVALID_CREDENTIALS'
      ? 'Current password is not correct. Repeated failures end this session.'
      : undefined;
  const nextError = error?.fieldMessage?.('newPassword');
  const otherError = error && !currentError && !nextError ? error : null;

  return (
    <Card>
      <CardHeader
        title="Change password"
        description="You confirm your current password first. All your other sessions are signed out."
      />
      <form onSubmit={submit} className="max-w-md space-y-4 p-5" noValidate>
        {done && (
          <Notice tone="positive">Password changed. Your other sessions were signed out.</Notice>
        )}
        <Field label="Current password" error={currentError}>
          {(props) => (
            <input
              {...props}
              type="password"
              autoComplete="current-password"
              className="input"
              value={form.current}
              onChange={(e) => {
                reset();
                setDone(false);
                setForm({ ...form, current: e.target.value });
              }}
            />
          )}
        </Field>
        <Field
          label="New password"
          error={nextError}
          hint="At least 15 characters; not a common password."
        >
          {(props) => (
            <input
              {...props}
              type="password"
              autoComplete="new-password"
              className="input"
              value={form.next}
              onChange={(e) => setForm({ ...form, next: e.target.value })}
            />
          )}
        </Field>
        <Field label="Confirm new password" error={mismatch ? 'Passwords do not match' : undefined}>
          {(props) => (
            <input
              {...props}
              type="password"
              autoComplete="new-password"
              className="input"
              value={form.confirm}
              onChange={(e) => setForm({ ...form, confirm: e.target.value })}
            />
          )}
        </Field>
        {otherError && <p className="text-sm text-negative">{errorMessage(otherError)}</p>}
        <Button
          type="submit"
          loading={pending}
          disabled={!form.current || !form.next || !form.confirm || mismatch}
        >
          Change password
        </Button>
      </form>
    </Card>
  );
}

export function SecuritySettingsPage() {
  const { state } = useSession();
  const s = state.session;
  return (
    <>
      <PageHeader
        eyebrow="Account"
        title="Security"
        description="Your sign-in sessions and password. NEXORA locks automatically after 15 minutes of inactivity."
      />
      <div className="space-y-6">
        <Card>
          <CardHeader title="This session" />
          <div className="px-5 py-2">
            <DetailList
              items={[
                ['Signed in as', `${state.user?.fullName} (${state.user?.email})`],
                ['Role', state.user?.role],
                ['Authenticated', formatDateTime(s?.authenticatedAt)],
                ['Ends if idle after', formatDateTime(s?.idleExpiresAt)],
                ['Ends at the latest', formatDateTime(s?.absoluteExpiresAt)],
              ]}
            />
          </div>
        </Card>
        <Sessions />
        <PasswordChange />
      </div>
    </>
  );
}
