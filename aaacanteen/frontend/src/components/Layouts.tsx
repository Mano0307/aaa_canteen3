import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { hasRole, homeFor, roleLabel, useAuth, useCollege, type Role } from '../state';
import { AAACETLogo, resolveCollegeBranding } from './CollegeBranding';
import { AAACETHeader } from './CollegeHeader';
import { AAACETFooter } from './CollegeFooter';

function useCollegeInfo() {
  const { user } = useAuth();
  const { collegeId } = useCollege();
  const [c, setC] = useState<any>(null);

  useEffect(() => {
    if (user?.college) {
      setC(user.college);
      return;
    }
    const id = user?.collegeId ?? collegeId;
    if (id) {
      api(`/colleges/${id}`).then(setC).catch(() => setC(null));
    } else {
      setC(null);
    }
  }, [collegeId, user]);

  return c;
}

export const Crest = ({ college }: { college: any }) => <AAACETLogo college={college} size="sm" />;

export function PublicLayout() {
  const college = useCollegeInfo();
  const { collegeId } = useCollege();
  const { user } = useAuth();
  const loc = useLocation();
  const isLanding = loc.pathname === '/';

  if (isLanding) {
    return (
      <div className="public-shell public-shell--picker">
        <main className="public-main">
          <Outlet />
        </main>
      </div>
    );
  }

  return (
    <div className="public-shell">
      <AAACETHeader variant="public" college={college} />
      <main className="public-main">
        <Outlet />
      </main>
    </div>
  );
}

const NAV: Record<string, { to: string; label: string; icon: string }[]> = {
  customer: [
    { to: '/home', label: 'Home', icon: '🏠' },
    { to: '/orders', label: 'My Orders', icon: '🧾' },
    { to: '/order-details', label: 'Order details', icon: '📋' },
    { to: '/notifications', label: 'Notifications', icon: '🔔' },
    { to: '/profile', label: 'Profile', icon: '👤' },
    { to: '/track', label: 'Track Order', icon: '🔎' },
  ],
  counter: [{ to: '/counter', label: 'Counter', icon: '💳' }],
  operations: [{ to: '/operations', label: 'Canteen Operations', icon: '🍳' }, { to: '/profile', label: 'Profile', icon: '👤' }],
  admin: [
    { to: '/admin', label: 'Admin', icon: '🛠️' },
    { to: '/counter', label: 'Counter View', icon: '💳' },
  ],
  super: [{ to: '/super', label: 'Colleges', icon: '🏫' }],
};

export function AppShell({ title, children }: { title: string; children: ReactNode }) {
  const { user, logout } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const college = useCollegeInfo();
  const [unread, setUnread] = useState(0);
  const showFooter = ['/home', '/counter', '/operations', '/admin', '/super'].includes(loc.pathname);

  useEffect(() => {
    if (user) {
      api('/notifications')
        .then((n: any[]) => setUnread(n.filter((x) => !x.isRead).length))
        .catch(() => {});
    }
  }, [user, title]);

  if (!user) return null;

  const sets: string[] = [];
  if (hasRole(user, 'STUDENT', 'TEACHER')) sets.push('customer');
  if (hasRole(user, 'FOOD_COUNTER')) sets.push('counter');
  if (hasRole(user, 'CANTEEN_OPERATIONS', 'KITCHEN', 'COLLECTION')) sets.push('operations');
  if (hasRole(user, 'COLLEGE_ADMIN')) sets.push('admin');
  if (hasRole(user, 'SUPER_ADMIN')) sets.push('super');
  const items = sets.flatMap((s) => NAV[s]).filter((v, i, a) => a.findIndex((x) => x.to === v.to) === i);
  const info = resolveCollegeBranding(college);

  return (
    <div className={`shell ${open ? 'open' : ''}`}>
      {open && <div className="sidebar-backdrop" onClick={() => setOpen(false)} aria-hidden="true" />}
      <aside className="sidebar" onClick={() => setOpen(false)}>
        <div className="brandtxt">
          <div className="sidebar__brand-row">
            <AAACETLogo college={college} size="sm" />
            <div>
              <b>AAACanteen</b>
              <span>{info.name}</span>
            </div>
          </div>
        </div>
        {items.map((i) =>
          i.to === '/order-details' ? (
            <button
              key={i.to}
              type="button"
              className="navbtn"
              onClick={async () => {
                try {
                  const orders: any[] = await api('/orders/mine');
                  const active = orders.find((o) => !['COLLECTED', 'CANCELLED'].includes(o.status));
                  nav(active ? `/orders/${active.id}` : '/orders?empty=1');
                } catch {
                  nav('/orders?empty=1');
                }
              }}
            >
              <span aria-hidden>{i.icon}</span>
              {i.label}
            </button>
          ) : (
            <NavLink key={i.to} to={i.to}>
              <span aria-hidden>{i.icon}</span>
              {i.label}
              {i.to === '/notifications' && unread > 0 ? (
                <span className="badge bad" style={{ marginLeft: 'auto' }}>{unread}</span>
              ) : null}
            </NavLink>
          ),
        )}
        <div className="spacer" />
        <button
          className="navbtn"
          onClick={async () => {
            await logout();
            nav('/');
          }}
        >
          <span aria-hidden>↩</span>Logout
        </button>
        <div className="who">
          <b>{user.fullName}</b>
          <br />
          {user.roles.map((r) => roleLabel(r)).join(', ')}
        </div>
      </aside>

      <div className="content">
        <AAACETHeader
          variant="dashboard"
          college={college}
          title={title}
          unread={unread}
          onOpenSidebar={() => setOpen(true)}
        />
        <main className="main">{children}</main>
        {showFooter && <AAACETFooter college={college} />}
      </div>
    </div>
  );
}

export function RequireRole({ roles, children }: { roles?: Role[]; children: ReactNode }) {
  const { user, loading } = useAuth();
  const nav = useNavigate();
  useEffect(() => {
    if (!loading && !user) nav('/login', { replace: true });
  }, [loading, user, nav]);
  if (loading || !user) return <div className="page"><div className="empty">Loading…</div></div>;
  if (roles && !hasRole(user, ...roles)) {
    return (
      <div className="page">
        <div className="card center">
          <h2>No access</h2>
          <p>Your account does not have permission to open this page.</p>
          <Link className="btn" to={homeFor(user)}>Go to my dashboard</Link>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}
