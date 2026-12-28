 import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api, imgUrl } from '../api';
import { hasRole, homeFor, roleLabel, useAuth, useCollege, type Role } from '../state';
import { AAACETLogo, resolveCollegeBranding } from './CollegeBranding';
import { AAACETHeader } from './CollegeHeader';
import { AAACETFooter } from './CollegeFooter';
import { useRevealAll } from './Reveal';
import { useNotifications } from '../hooks/useNotifications';
import './dashboard.css';

const LOGO = '/assets/college/aaacet-logo.png';
const DEFAULT_ADDRESS = 'Kamarajar Educational Road, Amathur, Sivakasi – 626 005, Tamil Nadu.';

/** Pages that also show the footer and the notification bell. */
const HOME_PAGES = ['/home', '/counter', '/operations', '/admin', '/super'];

type ShellCtxValue = { setTitle: (t: string) => void };
const ShellCtx = createContext<ShellCtxValue | null>(null);

type NavItem = { to: string; label: string; icon: string; sub?: boolean };

const NAV: Record<string, NavItem[]> = {
  customer: [
    { to: '/home', label: 'Home', icon: '🏠' },
    { to: '/orders', label: 'My Orders', icon: '🧾' },
    { to: '/order-details', label: 'Order details', icon: '📋' },
    { to: '/notifications', label: 'Notifications', icon: '🔔' },
    { to: '/profile', label: 'Profile', icon: '👤' },
    { to: '/track', label: 'Track Order', icon: '🔎' },
  ],
  counter: [
    { to: '/counter?tab=orders&show=active', label: 'Active orders', icon: '⏳' },
    { to: '/counter?tab=orders&show=done', label: 'Finished today', icon: '✅' },
    { to: '/counter?tab=bill', label: 'New bill', icon: '💳' },
    { to: '/counter?tab=menu', label: 'Menu', icon: '🍽️' },
    { to: '/counter?tab=stock', label: 'Stock', icon: '📦' },
  ],
  operations: [
    { to: '/operations?section=overview', label: 'Overview', icon: '📊' },
    { to: '/operations?section=kitchen&status=confirmed', label: 'Kitchen: Confirmed', icon: '🟦', sub: true },
    { to: '/operations?section=kitchen&status=preparing', label: 'Kitchen: Preparing', icon: '🔥', sub: true },
    { to: '/operations?section=kitchen&status=ready', label: 'Kitchen: Ready', icon: '✅', sub: true },
    { to: '/operations?section=ready', label: 'Ready for Collection', icon: '🛎️' },
    { to: '/operations?section=verify', label: 'Verify Token', icon: '🔎' },
    { to: '/operations?section=history', label: 'Collection History', icon: '📜' },
    { to: '/profile', label: 'Profile', icon: '👤' },
  ],
  admin: [
    { to: '/admin?tab=overview', label: 'Overview', icon: '📊' },
    { to: '/admin?tab=approvals', label: 'Approvals', icon: '✅' },
    { to: '/admin?tab=users', label: 'Users', icon: '👥' },
    { to: '/admin?tab=canteens', label: 'Canteens', icon: '🏫' },
    { to: '/admin?tab=departments', label: 'Departments', icon: '🏢' },
    { to: '/admin?tab=inventory', label: 'Inventory', icon: '📦' },
    { to: '/admin?tab=snack-purchase', label: 'Snack Purchase', icon: '🍪' },
    { to: '/admin?tab=ingredient-purchase', label: 'Ingredient Purchase', icon: '🥕' },
    { to: '/admin?tab=suppliers', label: 'Suppliers', icon: '🚚' },
    { to: '/admin?tab=stock-mgmt', label: 'Stock Mgmt', icon: '📋' },
    { to: '/admin?tab=profit', label: 'Profit', icon: '💰' },
    { to: '/admin?tab=reports', label: 'Reports & PDF', icon: '📄' },
    { to: '/admin?tab=orders', label: 'Orders & sales', icon: '🧾' },
    { to: '/admin?tab=theme', label: 'Theme', icon: '🎨' },
    { to: '/counter', label: 'Counter View', icon: '💳' },
  ],
  super: [{ to: '/super', label: 'Colleges', icon: '🏫' }],
};

const DEFAULTS: Record<string, Record<string, string>> = {
  '/counter': { tab: 'orders', show: 'active' },
  '/operations': { section: 'overview' },
  '/admin': { tab: 'overview' },
};

/** Highlights one item: same path, and every parameter of the item must match the URL. */
function isItemActive(to: string, pathname: string, search: string) {
  const [path, query] = to.split('?');
  if (path !== pathname) return false;
  const current = new URLSearchParams(search);
  for (const [k, v] of Object.entries(DEFAULTS[pathname] ?? {})) {
    if (!current.get(k)) current.set(k, v);
  }
  if (pathname === '/operations' && current.get('section') === 'kitchen' && !current.get('status')) {
    current.set('status', 'confirmed');
  }
  if (!query) return true;
  for (const [k, v] of new URLSearchParams(query).entries()) {
    if (current.get(k) !== v) return false;
  }
  return true;
}

/** Sidebar items for the signed-in user's roles. */
function navItemsFor(user: any): NavItem[] {
  if (!user) return [];
  const sets: string[] = [];
  if (hasRole(user, 'STUDENT', 'TEACHER', 'GUEST')) sets.push('customer');
  if (hasRole(user, 'FOOD_COUNTER')) sets.push('counter');
  if (hasRole(user, 'CANTEEN_OPERATIONS', 'KITCHEN', 'COLLECTION')) sets.push('operations');
  if (hasRole(user, 'COLLEGE_ADMIN')) sets.push('admin');
  if (hasRole(user, 'SUPER_ADMIN')) sets.push('super');
  return sets
    .flatMap((s) => NAV[s])
    .filter((v, i, a) => a.findIndex((x) => x.to === v.to) === i);
}

/** Title shown in the top bar when a page does not set its own. */
function defaultTitle(pathname: string) {
  if (pathname.startsWith('/orders/')) return 'Order details';
  if (pathname === '/orders') return 'My orders';
  if (pathname.startsWith('/track')) return 'Track order';
  if (pathname === '/notifications') return 'Notifications';
  if (pathname === '/profile') return 'Profile';
  if (pathname === '/home') return 'Home';
  if (pathname === '/counter') return 'Food counter';
  if (pathname === '/operations') return 'Canteen Operations';
  if (pathname === '/admin') return 'College admin';
  if (pathname === '/super') return 'Platform';
  if (pathname === '/staff/pickup') return 'Pickup orders';
  return 'Dashboard';
}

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

function HamburgerIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <path d="M3 6h18M3 12h18M3 18h18" />
    </svg>
  );
}

/** Bell with a red count. It rings for about a second when the unread count goes up. */
function BellButton({ unread }: { unread: number }) {
  const prev = useRef(unread);
  const [ringing, setRinging] = useState(false);

  useEffect(() => {
    if (unread > prev.current) {
      setRinging(true);
      const t = window.setTimeout(() => setRinging(false), 900);
      prev.current = unread;
      return () => window.clearTimeout(t);
    }
    prev.current = unread;
  }, [unread]);

  return (
    <Link to="/notifications" className="bell-btn" aria-label={`Notifications, ${unread} unread`}>
      <span className={`bell-icon ${ringing ? 'is-ringing' : ''}`} aria-hidden="true">🔔</span>
      {unread > 0 && (
        <span key={unread} className="bell-count">{unread > 99 ? '99+' : unread}</span>
      )}
    </Link>
  );
}

/** College logo, name and address, placed left of centre on every dashboard page. */
function DashboardBanner({ college }: { college: any }) {
  const info = resolveCollegeBranding(college);
  return (
    <div className="dash-banner">
      <div className="dash-banner__inner">
        <img className="dash-banner__logo" src={college?.logoUrl ? imgUrl(college.logoUrl) : LOGO} alt="" />
        <div className="dash-banner__text">
          <div className="dash-banner__name">{info.headerName}</div>
          <div className="dash-banner__addr">{college?.address || DEFAULT_ADDRESS}</div>
        </div>
      </div>
    </div>
  );
}

/** Header for visitors who are not signed in. */
function PublicFrame({ children }: { children: ReactNode }) {
  const college = useCollegeInfo();
  return (
    <div className="public-shell">
      <AAACETHeader variant="public" college={college} />
      <main className="public-main">{children}</main>
    </div>
  );
}

export function PublicLayout() {
  const loc = useLocation();
  if (loc.pathname === '/') {
    return (
      <div className="public-shell public-shell--picker">
        <main className="public-main">
          <Outlet />
        </main>
      </div>
    );
  }
  return (
    <PublicFrame>
      <Outlet />
    </PublicFrame>
  );
}

/**
 * The dashboard frame: sidebar, banner, top bar and content.
 * Every signed-in page is rendered inside it, so the sidebar and header never change between pages.
 */
function DashboardFrame({ title, children }: { title: string; children: ReactNode }) {
  const { user, logout } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const college = useCollegeInfo();
  const mainRef = useRef<HTMLElement>(null);
  const { unread } = useNotifications(Boolean(user));
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const items = navItemsFor(user);
  const isHome = HOME_PAGES.includes(loc.pathname);

  useRevealAll(mainRef, Boolean(user));

  // The sidebar stays open after a menu click. It closes only with ✕, the hamburger, the dark area, or Esc.
  const closeNav = useCallback(() => {
    if (!open || closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    window.setTimeout(() => {
      setOpen(false);
      setClosing(false);
      closingRef.current = false;
    }, 200 + items.length * 40);
  }, [open, items.length]);

  const toggleNav = () => {
    if (open) closeNav();
    else setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeNav();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, closeNav]);

  const openLatestOrder = async () => {
    try {
      const orders: any[] = await api('/orders/mine');
      const current = orders.find((o) => !['COLLECTED', 'CANCELLED'].includes(o.status));
      nav(current ? `/orders/${current.id}` : '/orders?empty=1');
    } catch {
      nav('/orders?empty=1');
    }
  };

  if (!user) return null;

  return (
    <div className={`app-shell ${open ? 'is-open' : ''} ${closing ? 'is-closing' : ''}`}>
      {open && <div className="app-backdrop" onClick={closeNav} aria-hidden="true" />}

      <aside className="app-sidebar" aria-label="Main navigation" style={{ '--n': items.length + 1 } as any}>
        <button type="button" className="app-close" onClick={closeNav} aria-label="Close navigation menu">✕</button>

        <div className="app-brand">
          <div className="app-brand__name">AAACanteen</div>
          <img className="app-brand__logo" src={college?.logoUrl ? imgUrl(college.logoUrl) : LOGO} alt="" />
        </div>

        <nav className="app-nav">
          {items.map((i, idx) => {
            if (i.to === '/order-details') {
              return (
                <button key={i.to} type="button" style={{ '--i': idx } as any} onClick={openLatestOrder}>
                  <span aria-hidden>{i.icon}</span>
                  {i.label}
                </button>
              );
            }
            const active = isItemActive(i.to, loc.pathname, loc.search);
            const cls = [active ? 'active' : '', i.sub ? 'sub' : ''].filter(Boolean).join(' ') || undefined;
            return (
              <Link
                key={i.to}
                to={i.to}
                className={cls}
                aria-current={active ? 'page' : undefined}
                style={{ '--i': idx } as any}
              >
                <span aria-hidden>{i.icon}</span>
                {i.label}
                {i.to === '/notifications' && unread > 0 ? (
                  <span className="badge bad" style={{ marginLeft: 'auto' }}>{unread}</span>
                ) : null}
              </Link>
            );
          })}
          <button
            type="button"
            style={{ '--i': items.length } as any}
            onClick={async () => {
              await logout();
              nav('/');
            }}
          >
            <span aria-hidden>↩</span>
            Logout
          </button>
        </nav>

        <div className="app-spacer" />
        <div className="app-who">
          <b>{user.fullName}</b>
          <br />
          {user.roles.map((r: string) => roleLabel(r)).join(', ')}
        </div>
      </aside>

      <div className="app-content">
        <DashboardBanner college={college} />

        <header className="app-topline">
          <button
            type="button"
            className="app-menu-btn"
            onClick={toggleNav}
            aria-label={open ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={open}
          >
            <HamburgerIcon />
          </button>
          <h2 className="topline__title">{title}</h2>
          <span className="grow" />
          {isHome && <BellButton unread={unread} />}
        </header>

        <main ref={mainRef} className="main">{children}</main>
        {isHome && <AAACETFooter college={college} />}
      </div>
    </div>
  );
}

/** Wraps every signed-in route. Visitors (for example a guest with a tracking link) get the public header. */
export function DashboardLayout() {
  const { user, loading } = useAuth();
  const loc = useLocation();
  const [titles, setTitles] = useState<Record<string, string>>({});
  const pathname = loc.pathname;

  const setTitle = useCallback((t: string) => {
    setTitles((prev) => (prev[pathname] === t ? prev : { ...prev, [pathname]: t }));
  }, [pathname]);
  const ctx = useMemo(() => ({ setTitle }), [setTitle]);

  if (loading) return <div className="page"><div className="empty">Loading…</div></div>;
  if (!user) {
    return (
      <PublicFrame>
        <Outlet />
      </PublicFrame>
    );
  }

  const title = titles[pathname] ?? defaultTitle(pathname);
  return (
    <ShellCtx.Provider value={ctx}>
      <DashboardFrame title={title}>
        <Outlet />
      </DashboardFrame>
    </ShellCtx.Provider>
  );
}

/**
 * Pages call AppShell with their title. Inside DashboardLayout it only sets the title and renders the page.
 */
export function AppShell({ title, children }: { title: string; children: ReactNode }) {
  const ctx = useContext(ShellCtx);
  useEffect(() => {
    if (ctx) ctx.setTitle(title);
  }, [ctx, title]);
  if (ctx) return <>{children}</>;
  return <StandaloneDashboard title={title}>{children}</StandaloneDashboard>;
}

function StandaloneDashboard({ title, children }: { title: string; children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="page"><div className="empty">Loading…</div></div>;
  if (!user) return null;
  return <DashboardFrame title={title}>{children}</DashboardFrame>;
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