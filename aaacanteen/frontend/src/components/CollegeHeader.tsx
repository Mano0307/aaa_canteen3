 import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { getGuestSession, homeFor, useAuth, useCart } from '../state';
import { CollegeBranding, resolveCollegeBranding } from './CollegeBranding';

function HamburgerIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <path d="M3 6h18M3 12h18M3 18h18" />
    </svg>
  );
}

/** Bell with a red count. It rings for about a second whenever the unread count goes up. */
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

export function AAACETHeader({
  variant = 'public',
  college,
  title,
  unread = 0,
  onOpenSidebar,
}: {
  variant?: 'public' | 'dashboard';
  college?: any;
  title?: string;
  unread?: number;
  onOpenSidebar?: () => void;
}) {
  const { user, logout } = useAuth();
  const cart = useCart();
  const nav = useNavigate();
  const loc = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);

  const info = resolveCollegeBranding(college ?? user?.college);

  useEffect(() => {
    setMenuOpen(false);
  }, [loc.pathname]);

  if (variant === 'dashboard') {
    return (
      <header className="college-header college-header--dashboard dash-header">
        <div className="topline">
          {onOpenSidebar && (
            <button
              type="button"
              className="dash-menu-btn menu-btn"
              onClick={onOpenSidebar}
              aria-label="Open navigation menu"
              title="Menu"
            >
              <HamburgerIcon />
            </button>
          )}
          <h2 className="topline__title">{title}</h2>
          <span className="grow" />
          <BellButton unread={unread} />
        </div>
      </header>
    );
  }

  const guest = !user ? getGuestSession() : null;
  const homePath = guest ? (guest.canteenId ? `/guest/dashboard/${guest.canteenId}` : '/guest/dashboard') : '/';

  return (
    <header className="college-header college-header--public">
      <div className="college-banner" style={{ backgroundColor: 'var(--navy)', minHeight: 'clamp(80px, 4vw, 180px)' }}>
        <div className="college-banner__inner">
          <Link to={homePath} className="college-banner__brand-link" aria-label={info.headerName}>
            <CollegeBranding college={college} size="lg" showAddress useHeaderName inverse />
          </Link>
          <div className="college-banner__actions">
            {user ? (
              <>
                <Link to={homeFor(user)} className="college-banner__link">
                  {user.fullName.split(' ')[0]}'s Dashboard
                </Link>
                <button
                  type="button"
                  className="college-banner__link college-banner__link--btn"
                  onClick={async () => {
                    await logout();
                    nav('/');
                  }}
                >
                  Logout
                </button>
              </>
            ) : (
              <>
                <Link to="/login" className="college-banner__link">Login</Link>
                <Link to="/register" className="college-banner__link">Register</Link>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="navbar-wrap">
        <div className="navbar">
          <Link to={homePath} className="logo" aria-label="AAACanteen home">
            AAA<em>Canteen</em>
          </Link>
          <nav className={`navlinks ${menuOpen ? 'is-open' : ''}`} id="public-nav-menu" aria-label="Main navigation">
            <NavLink to={homePath} end>Home</NavLink>
            <NavLink to="/track">Track Order</NavLink>
            <NavLink to="/help">Help</NavLink>
            <NavLink to="/contact">Contact</NavLink>
          </nav>
          <div className="navbar__right">
            <Link to="/cart" className="btn ghost sm cartlink" aria-label={`Cart, ${cart.count} items`}>
              Cart{cart.count > 0 && <span className="dot">{cart.count}</span>}
            </Link>
            <button
              type="button"
              className="btn ghost sm nav-toggle"
              aria-expanded={menuOpen}
              aria-controls="public-nav-menu"
              aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              onClick={() => setMenuOpen((o) => !o)}
            >
              {menuOpen ? '✕' : '☰'}
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}

export const CollegeHeader = AAACETHeader;