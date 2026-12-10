import { Link } from 'react-router';

export function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="text-sm font-medium text-ink-muted">404</p>
      <h1 className="text-2xl font-semibold text-ink">Page not found</h1>
      <p className="text-sm text-ink-muted">The page you are looking for does not exist.</p>
      <Link to="/" className="mt-2 font-medium text-brand-700 hover:underline">
        Back to NEXORA
      </Link>
    </main>
  );
}
