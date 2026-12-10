// Customer banking portal (/app/*). Loaded as its own bundle; screens arrive in Batch 7.
import { ComingSoon, PortalShell } from '../../components/PortalShell.jsx';

export function CustomerShell() {
  return <PortalShell label="Banking" accentClass="border-t-4 border-t-brand-600" />;
}

export function CustomerHome() {
  return (
    <ComingSoon
      title="Customer banking portal"
      description="Sign-in, accounts, transfers, beneficiaries and statements will appear here."
    />
  );
}
