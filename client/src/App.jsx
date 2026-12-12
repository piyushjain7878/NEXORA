import { lazy, Suspense } from 'react';
import { createBrowserRouter, Outlet } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { FullPageStatus, RequireRole } from './auth/guards.jsx';
import { SessionProvider } from './auth/SessionProvider.jsx';
import { Spinner } from './components/ui.jsx';
import { LoginPage, RegisterPage } from './pages/AuthPages.jsx';
import { Landing } from './pages/Landing.jsx';
import { NotFound } from './pages/NotFound.jsx';

// Each workspace is its own bundle, and is only loaded after the role check passes: a CUSTOMER
// session never downloads the operations console, and staff never load customer banking.
const CustomerPortal = lazy(() => import('./portals/customer/CustomerPortal.jsx'));
const AdminPortal = lazy(() => import('./portals/admin/AdminPortal.jsx'));

function Loading() {
  return (
    <FullPageStatus>
      <span className="inline-flex items-center gap-2" role="status">
        <Spinner /> Loading…
      </span>
    </FullPageStatus>
  );
}

function Root() {
  return (
    <SessionProvider>
      <Outlet />
    </SessionProvider>
  );
}

const router = createBrowserRouter([
  {
    Component: Root,
    children: [
      { path: '/', Component: Landing },
      { path: '/login', Component: LoginPage },
      { path: '/register', Component: RegisterPage },
      {
        path: '/app/*',
        element: (
          <RequireRole role="CUSTOMER">
            <Suspense fallback={<Loading />}>
              <CustomerPortal />
            </Suspense>
          </RequireRole>
        ),
      },
      {
        path: '/admin/*',
        element: (
          <RequireRole role="ADMIN">
            <Suspense fallback={<Loading />}>
              <AdminPortal />
            </Suspense>
          </RequireRole>
        ),
      },
      { path: '*', Component: NotFound },
    ],
  },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
