import { useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { homeFor, roleLabel, useAuth, useCart } from '../state';
import { CollegeBranding, resolveCollegeBranding } from './CollegeBranding';

function headerBackgroundStyle() {
  return {
    backgroundColor: 'var(--navy)',
    backgroundImage: 'none',
  };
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
  const bgStyle = headerBackgroundStyle();

  useEffect(() => {
    setMenuOpen(false);
  }, [loc.pathname]);

  if (variant === 'dashboard') {
    return (
      <header className="college-header college-header--dashboard">
        <div className="college-banner college-banner--compact" style={bgStyle}>
          <div className="college-banner__inner">
            <CollegeBranding college={college ?? user?.college} size="md" showAddress useHeaderName inverse />
            <div className="college-banner__actions">
              <Link to="/canteens" className="btn sm ghost">Public Menu</Link>
              {user && (
                <span className="college-banner__role">
                  {user.roles.map((r) => roleLabel(r)).join(', ')}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="topline">
          {onOpenSidebar && (
            <button
              type="button"
              className="btn sm ghost menu-btn"
              onClick={onOpenSidebar}
              aria-label="Open navigation menu"
            >
              ☰ Menu
            </button>
          )}
          <h2 className="topline__title">{title}</h2>
          <span className="grow" />
          {unread > 0 && (
            <Link to="/notifications" className="badge bad">
              {unread} new
            </Link>
          )}
        </div>
      </header>
    );
  }

  return (
    <header className="college-header college-header--public">
      <div className="college-banner" style={bgStyle}>
        <div className="college-banner__inner">
          <Link to="/" className="college-banner__brand-link" aria-label={info.headerName}>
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
            <Link to="/" className="btn sm ghost">Select College</Link>
          </div>
        </div>
      </div>

      <div className="navbar-wrap">
        <div className="navbar">
          <Link to="/" className="logo" aria-label="AAACanteen home">
            AAA<em>Canteen</em>
          </Link>

          <nav className={`navlinks ${menuOpen ? 'is-open' : ''}`} id="public-nav-menu" aria-label="Main navigation">
            <NavLink to="/" end>Home</NavLink>
            <NavLink to="/canteens">Menu</NavLink>
            <NavLink to="/track">Track Order</NavLink>
            <NavLink to="/help">Help</NavLink>
            <NavLink to="/contact">Contact</NavLink>
          </nav>

          <div className="navbar__right">
            <Link to="/cart" className="btn ghost sm cartlink" aria-label={`Cart, ${cart.count} items`}>
              Cart{cart.count > 0 && <span className="dot">{cart.count}</span>}
            </Link>
            <Link to={cart.canteenId ? `/c/${cart.canteenId}` : '/canteens'} className="btn red sm">
              Order now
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
