// Route guards. The server enforces every permission; these only decide what to render, so a
// CUSTOMER never loads or sees the operations console and vice versa.
import { Navigate, useLocation } from 'react-router';
import { Button, ButtonLink, Spinner } from '../components/ui.jsx';
import { Wordmark } from '../components/Wordmark.jsx';
import { LockScreen } from './LockScreen.jsx';
import { useSession } from './SessionProvider.jsx';

export const homeFor = (role) => (role === 'ADMIN' ? '/admin' : '/app');

export function FullPageStatus({ title, children }) {
  return (
    <div className="grid min-h-screen place-items-center bg-navy-950 px-6 text-center">
      <div className="max-w-sm">
        <div className="mb-6 text-white [&_a]:text-white [&_span]:text-navy-300">
          <Wordmark />
        </div>
        {title && <h1 className="text-lg font-semibold text-white">{title}</h1>}
        <div className="mt-3 text-sm text-navy-200">{children}</div>
      </div>
    </div>
  );
}

export function RequireRole({ role, children }) {
  const { state, session } = useSession();
  const location = useLocation();

  if (state.status === 'loading') {
    return (
      <FullPageStatus>
        <span className="inline-flex items-center gap-2" role="status">
          <Spinner /> Restoring your session…
        </span>
      </FullPageStatus>
    );
  }
  if (state.status === 'unavailable') {
    return (
      <FullPageStatus title="NEXORA is unreachable">
        <p>We could not contact the server. Check your connection.</p>
        <Button className="mt-4" onClick={() => session.restore()}>
          Try again
        </Button>
      </FullPageStatus>
    );
  }
  if (state.status === 'locked') return <LockScreen />;
  if (state.status !== 'authenticated') {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  if (state.user.role !== role) {
    return (
      <FullPageStatus title="This area is not available to your account">
        <p>
          {role === 'ADMIN'
            ? 'The operations console is for NEXORA staff only.'
            : 'Staff accounts do not have customer banking.'}
        </p>
        <ButtonLink to={homeFor(state.user.role)} className="mt-5">
          Go to your workspace
        </ButtonLink>
      </FullPageStatus>
    );
  }
  return children;
}
