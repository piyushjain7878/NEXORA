// Shown instead of any page while the session is locked. Nothing from the previous screen stays
// on display; unlocking needs the account password (POST /auth/unlock).
import { useState } from 'react';
import { Button, errorMessage, Field } from '../components/ui.jsx';
import { FullPageStatus } from './guards.jsx';
import { useSession } from './SessionProvider.jsx';

export function LockScreen() {
  const { state, session } = useSession();
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);

  async function submit(event) {
    event.preventDefault();
    if (pending || !password) return;
    setPending(true);
    setError(null);
    try {
      await session.unlock(password);
    } catch (err) {
      setError(err);
      setPassword('');
    } finally {
      setPending(false);
    }
  }

  return (
    <FullPageStatus title="Your session is locked">
      <p>
        {state.user
          ? `${state.user.fullName.split(' ')[0]}, your session is locked.`
          : 'This session is locked.'}{' '}
        NEXORA locks after 15 minutes without activity, or when you lock it. Enter your password to
        continue.
      </p>
      <form onSubmit={submit} className="mt-6 space-y-4 rounded-2xl bg-surface p-5 text-left">
        <Field
          label="Password"
          error={
            error &&
            (error.code === 'INVALID_CREDENTIALS'
              ? 'That password is not correct. Repeated failures end the session.'
              : errorMessage(error))
          }
        >
          {(props) => (
            <input
              {...props}
              type="password"
              autoComplete="current-password"
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoFocus
            />
          )}
        </Field>
        <Button type="submit" className="w-full" loading={pending} disabled={!password}>
          Unlock
        </Button>
        <Button variant="ghost" className="w-full" onClick={() => session.logout()}>
          Sign out instead
        </Button>
      </form>
    </FullPageStatus>
  );
}
