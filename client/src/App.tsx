import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import type { Role } from './api/types';
import { useAuth } from './auth/AuthContext';
import { ButtonLink } from './components/Button';
import { Layout } from './components/Layout';
import { EmptyState, Loading } from './components/States';
import { homeFor } from './lib/access';
import { ApprovalsPage } from './pages/ApprovalsPage';
import { AuditPage } from './pages/AuditPage';
import { LoginPage } from './pages/LoginPage';
import { MyRequestsPage } from './pages/MyRequestsPage';
import { NewRequestPage } from './pages/NewRequestPage';
import { RequestDetailPage } from './pages/RequestDetailPage';
import { ResourcesPage } from './pages/ResourcesPage';
import { SignupPage } from './pages/SignupPage';
import { UsersPage } from './pages/UsersPage';

/** Everything inside needs someone signed in; anyone else is sent to sign in and brought back afterwards. */
function RequireAuth() {
  const { user } = useAuth();
  const location = useLocation();
  if (user === undefined) return <Loading label="Opening Lapse…" />;
  if (user === null) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return <Outlet />;
}

/** The page exists only for these roles. Everyone else is told so, and pointed to their own home. */
function RequireRole({ roles }: { roles: Role[] }) {
  const { user } = useAuth();
  if (!user) return null;
  if (!roles.includes(user.role)) {
    return (
      <EmptyState
        title="This page is not for your account"
        action={
          <ButtonLink to={homeFor(user.role)} variant="primary">
            Go to my page
          </ButtonLink>
        }
      >
        Only {roles.length === 1 ? `${roles[0]}s` : 'approvers and admins'} can open it. If you think you should have access, ask an administrator.
      </EmptyState>
    );
  }
  return <Outlet />;
}

/** The front door: approvers and admins start at the queue, everyone else at their requests. */
function Home() {
  const { user } = useAuth();
  return <Navigate to={user ? homeFor(user.role) : '/login'} replace />;
}

function NotFound() {
  const { user } = useAuth();
  return (
    <EmptyState
      title="We could not find that page"
      action={
        <ButtonLink to={user ? homeFor(user.role) : '/login'} variant="primary">
          Go to my page
        </ButtonLink>
      }
    >
      The link may be old or mistyped.
    </EmptyState>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/signup" element={<SignupPage />} />
      <Route element={<RequireAuth />}>
        <Route element={<Layout />}>
          <Route index element={<Home />} />
          <Route path="/requests" element={<MyRequestsPage />} />
          <Route path="/requests/new" element={<NewRequestPage />} />
          <Route path="/requests/:id" element={<RequestDetailPage />} />
          <Route element={<RequireRole roles={['approver', 'admin']} />}>
            <Route path="/approvals" element={<ApprovalsPage />} />
          </Route>
          <Route element={<RequireRole roles={['admin']} />}>
            <Route path="/admin/resources" element={<ResourcesPage />} />
            <Route path="/admin/users" element={<UsersPage />} />
            <Route path="/admin/audit" element={<AuditPage />} />
          </Route>
          <Route path="*" element={<NotFound />} />
        </Route>
      </Route>
    </Routes>
  );
}
