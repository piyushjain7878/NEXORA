// Sign in and registration (docs/api/auth.md 4.1 and 4.2).
import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';
import { homeFor } from '../auth/guards.jsx';
import { useSession } from '../auth/SessionProvider.jsx';
import { SimulationNotice } from '../components/SimulationNotice.jsx';
import { Button, errorMessage, Field, Notice } from '../components/ui.jsx';
import { Wordmark } from '../components/Wordmark.jsx';

const REASONS = {
  expired: 'Your session has ended. Please sign in again.',
  signed_out: 'You have signed out.',
  signed_out_everywhere: 'You have signed out of every session.',
};

function AuthLayout({ title, subtitle, children, footer }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-navy-950 p-12 text-white lg:flex">
        <div className="[&_a]:text-white [&_span]:text-navy-300">
          <Wordmark />
        </div>
        <div className="max-w-md">
          <p className="text-xs font-semibold tracking-wider text-amber-400 uppercase">
            Banking simulation
          </p>
          <h2 className="mt-3 text-3xl leading-tight font-semibold tracking-tight">
            Every rupee accounted for, twice.
          </h2>
          <p className="mt-4 text-sm leading-relaxed text-navy-200">
            NEXORA records each movement as a balanced double-entry journal, protects every transfer
            from duplicates and overdrafts, and logs every security event.
          </p>
          <ul className="mt-8 space-y-3 text-sm text-navy-200">
            {[
              'Atomic transfers with idempotency keys',
              'Session lock, step-up confirmation and refresh-token rotation',
              'Append-only ledger with live reconciliation',
            ].map((item) => (
              <li key={item} className="flex items-center gap-3">
                <span className="size-1.5 rounded-full bg-brand-400" aria-hidden="true" />
                {item}
              </li>
            ))}
          </ul>
        </div>
        <p className="text-xs text-navy-300">No real money is processed.</p>
      </aside>
      <main className="flex flex-col justify-center px-6 py-12 sm:px-12">
        <div className="mx-auto w-full max-w-sm">
          <div className="mb-8 lg:hidden">
            <Wordmark />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">{title}</h1>
          <p className="mt-1 text-sm text-ink-muted">{subtitle}</p>
          <div className="mt-8">{children}</div>
          <p className="mt-6 text-sm text-ink-muted">{footer}</p>
          <div className="mt-10">
            <SimulationNotice />
          </div>
        </div>
      </main>
    </div>
  );
}

export function LoginPage() {
  const { state, session } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);

  if (state.status === 'authenticated') {
    return <Navigate to={homeFor(state.user.role)} replace />;
  }

  const next = params.get('next');
  const registered = location.state?.registered;

  async function submit(event) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const { user } = await session.login(form);
      const home = homeFor(user.role);
      navigate(next && next.startsWith(home) ? next : home, { replace: true });
    } catch (err) {
      setError(err);
      setForm((f) => ({ ...f, password: '' }));
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthLayout
      title="Sign in to NEXORA"
      subtitle="Customers and staff use the same sign-in."
      footer={
        <>
          New to NEXORA?{' '}
          <Link to="/register" className="font-semibold text-brand-600 hover:underline">
            Create an account
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-5" noValidate>
        {registered && (
          <Notice tone="positive">
            If that email can be registered, your account is ready. Sign in to continue.
          </Notice>
        )}
        {!registered && REASONS[state.reason] && <Notice>{REASONS[state.reason]}</Notice>}
        {error && (
          <div role="alert" className="rounded-xl bg-negative-50 px-4 py-3 text-sm text-negative">
            {errorMessage(error)}
          </div>
        )}
        <Field label="Email">
          {(props) => (
            <input
              {...props}
              type="email"
              autoComplete="email"
              className="input"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              required
            />
          )}
        </Field>
        <Field label="Password">
          {(props) => (
            <input
              {...props}
              type="password"
              autoComplete="current-password"
              className="input"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              required
            />
          )}
        </Field>
        <Button
          type="submit"
          className="w-full"
          loading={pending}
          disabled={!form.email || !form.password}
        >
          Sign in
        </Button>
      </form>
    </AuthLayout>
  );
}

export function RegisterPage() {
  const { state, session } = useSession();
  const navigate = useNavigate();
  const [form, setForm] = useState({ fullName: '', email: '', password: '', confirm: '' });
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);

  if (state.status === 'authenticated') {
    return <Navigate to={homeFor(state.user.role)} replace />;
  }

  const mismatch = form.confirm && form.confirm !== form.password;
  const field = (name) => error?.fieldMessage?.(name);

  async function submit(event) {
    event.preventDefault();
    if (pending || mismatch) return;
    setPending(true);
    setError(null);
    try {
      await session.register({
        fullName: form.fullName,
        email: form.email,
        password: form.password,
      });
      navigate('/login', { state: { registered: true }, replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthLayout
      title="Create your account"
      subtitle="Open a simulated NEXORA customer profile."
      footer={
        <>
          Already registered?{' '}
          <Link to="/login" className="font-semibold text-brand-600 hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-5" noValidate>
        {error && !error.details && (
          <div role="alert" className="rounded-xl bg-negative-50 px-4 py-3 text-sm text-negative">
            {errorMessage(error)}
          </div>
        )}
        <Field label="Full name" error={field('fullName')}>
          {(props) => (
            <input
              {...props}
              autoComplete="name"
              className="input"
              value={form.fullName}
              onChange={(e) => setForm({ ...form, fullName: e.target.value })}
            />
          )}
        </Field>
        <Field label="Email" error={field('email')}>
          {(props) => (
            <input
              {...props}
              type="email"
              autoComplete="email"
              className="input"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          )}
        </Field>
        <Field
          label="Password"
          error={field('password')}
          hint="At least 15 characters. A short phrase of unrelated words works well."
        >
          {(props) => (
            <input
              {...props}
              type="password"
              autoComplete="new-password"
              className="input"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
            />
          )}
        </Field>
        <Field label="Confirm password" error={mismatch ? 'Passwords do not match' : undefined}>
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
        <Button
          type="submit"
          className="w-full"
          loading={pending}
          disabled={!form.fullName || !form.email || !form.password || !form.confirm || mismatch}
        >
          Create account
        </Button>
      </form>
    </AuthLayout>
  );
}
