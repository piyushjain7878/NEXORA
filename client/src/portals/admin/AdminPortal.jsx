// Administrative operations console (/admin/*). Loaded as its own bundle so customer sessions
// never download staff screens; screens arrive in Batch 8.
import { ComingSoon, PortalShell } from '../../components/PortalShell.jsx';

export function AdminShell() {
  return <PortalShell label="Operations" accentClass="border-t-4 border-t-ink" />;
}

export function AdminHome() {
  return (
    <ComingSoon
      title="Operations console"
      description="Review queues, reconciliation, audit logs and analytics for staff will appear here."
    />
  );
}
