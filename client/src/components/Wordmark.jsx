import { Link } from 'react-router';

export function Wordmark({ suffix }) {
  return (
    <Link to="/" className="inline-flex items-baseline gap-2 text-ink no-underline">
      <span className="text-lg font-semibold tracking-[0.18em]">NEXORA</span>
      {suffix && <span className="text-sm font-medium text-ink-muted">{suffix}</span>}
    </Link>
  );
}
