import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { Landing } from './pages/Landing.jsx';
import { NotFound } from './pages/NotFound.jsx';

// The two workspaces are separate route trees, each lazy-loaded into its own bundle.
const router = createBrowserRouter([
  { path: '/', Component: Landing },
  {
    path: '/app',
    lazy: async () => {
      const { CustomerShell } = await import('./portals/customer/CustomerPortal.jsx');
      return { Component: CustomerShell };
    },
    children: [
      {
        index: true,
        lazy: async () => {
          const { CustomerHome } = await import('./portals/customer/CustomerPortal.jsx');
          return { Component: CustomerHome };
        },
      },
    ],
  },
  {
    path: '/admin',
    lazy: async () => {
      const { AdminShell } = await import('./portals/admin/AdminPortal.jsx');
      return { Component: AdminShell };
    },
    children: [
      {
        index: true,
        lazy: async () => {
          const { AdminHome } = await import('./portals/admin/AdminPortal.jsx');
          return { Component: AdminHome };
        },
      },
    ],
  },
  { path: '*', Component: NotFound },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
