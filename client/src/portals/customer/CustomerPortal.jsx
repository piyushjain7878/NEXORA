// Customer banking portal (/app/*). Loaded as its own bundle, only for CUSTOMER sessions.
import { Route, Routes } from 'react-router';
import { AppShell } from '../../components/AppShell.jsx';
import { SecuritySettingsPage } from '../../pages/SecuritySettings.jsx';
import { NotFound } from '../../pages/NotFound.jsx';
import { AccountDetailPage, AccountsPage, TransactionsPage } from './Accounts.jsx';
import { BeneficiariesPage } from './Beneficiaries.jsx';
import { Dashboard } from './Dashboard.jsx';
import { NotificationsPage, useUnreadNotifications } from './Notifications.jsx';
import { TransferPage } from './Transfer.jsx';

const NAV = [
  { to: '/app', label: 'Dashboard', icon: 'home', end: true },
  { to: '/app/accounts', label: 'Accounts', icon: 'accounts' },
  { to: '/app/transfer', label: 'Transfer', icon: 'transfer' },
  { to: '/app/beneficiaries', label: 'Payees', icon: 'payees' },
  { to: '/app/transactions', label: 'History', icon: 'history' },
  { to: '/app/notifications', label: 'Notifications', icon: 'bell' },
  { to: '/app/security', label: 'Security', icon: 'security' },
];

export default function CustomerPortal() {
  const unread = useUnreadNotifications();
  const items = NAV.map((item) =>
    item.to === '/app/notifications' ? { ...item, badge: unread } : item,
  );
  return (
    <Routes>
      <Route element={<AppShell label="Banking" items={items} />}>
        <Route index element={<Dashboard />} />
        <Route path="accounts" element={<AccountsPage />} />
        <Route path="accounts/:accountId" element={<AccountDetailPage />} />
        <Route path="transfer" element={<TransferPage />} />
        <Route path="beneficiaries" element={<BeneficiariesPage />} />
        <Route path="transactions" element={<TransactionsPage />} />
        <Route path="notifications" element={<NotificationsPage />} />
        <Route path="security" element={<SecuritySettingsPage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
