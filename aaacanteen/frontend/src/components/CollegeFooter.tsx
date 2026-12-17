import { Link } from 'react-router-dom';
import { hasRole, homeFor, useAuth } from '../state';
import { AAACETLogo, resolveCollegeBranding } from './CollegeBranding';

function MapPinIcon() {
  return (
    <svg className="footer-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
      <circle cx="12" cy="10" r="3" />
    </svg>
  );
}

function MailIcon() {
  return (
    <svg className="footer-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect width="20" height="16" x="2" y="4" rx="2" />
      <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
    </svg>
  );
}

function PhoneIcon() {
  return (
    <svg className="footer-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
    </svg>
  );
}

function UtensilsIcon() {
  return (
    <svg className="footer-heading-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2" />
      <path d="M7 2v20" />
      <path d="M21 15V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7" />
    </svg>
  );
}

function HeadsetIcon() {
  return (
    <svg className="footer-heading-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3" />
    </svg>
  );
}

function getQuickLinks(user: ReturnType<typeof useAuth>['user']) {
  if (!user) {
    return [
      { to: '/', label: 'Home' },
      { to: '/canteens', label: 'Menu' },
      { to: '/track', label: 'My Orders' },
      { to: '/cart', label: 'Cart' },
    ];
  }
  if (hasRole(user, 'STUDENT', 'TEACHER')) {
    return [
      { to: '/home', label: 'Home' },
      { to: '/canteens', label: 'Menu' },
      { to: '/orders', label: 'My Orders' },
      { to: '/cart', label: 'Cart' },
    ];
  }
  const links: { to: string; label: string }[] = [
    { to: homeFor(user), label: 'Dashboard' },
    { to: '/canteens', label: 'Menu' },
  ];
  if (hasRole(user, 'COLLEGE_ADMIN', 'FOOD_COUNTER')) links.push({ to: '/counter', label: 'Counter' });
  if (hasRole(user, 'COLLEGE_ADMIN', 'FOOD_COUNTER', 'KITCHEN')) links.push({ to: '/kitchen', label: 'Kitchen' });
  if (hasRole(user, 'COLLEGE_ADMIN', 'FOOD_COUNTER', 'COLLECTION')) links.push({ to: '/collect', label: 'Collection' });
  links.push({ to: '/notifications', label: 'Notifications' });
  links.push({ to: '/profile', label: 'Profile' });
  return links.filter((v, i, a) => a.findIndex((x) => x.to === v.to) === i).slice(0, 5);
}

export function AAACETFooter({ college }: { college?: any }) {
  const { user } = useAuth();
  const info = resolveCollegeBranding(college ?? user?.college);
  const quickLinks = getQuickLinks(user);

  const addressLines = info.address
    ? info.address.split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  return (
    <footer className="college-footer" aria-label="Site footer">
      <div className="college-footer__wave" aria-hidden="true">
        <svg viewBox="0 0 1440 44" preserveAspectRatio="none">
          <path
            d="M0,18 C320,-6 620,42 980,26 C1180,17 1330,6 1440,2 L1440,44 L0,44 Z"
            fill="#F4C542"
          />
          <path
            d="M0,25 C320,1 620,48 980,32 C1180,23 1330,13 1440,9 L1440,44 L0,44 Z"
            fill="#14265C"
          />
        </svg>
      </div>

      <div className="college-footer__inner">
        <div className="college-footer__grid">
          <div className="college-footer__col college-footer__brand">
            <div className="college-footer__logo-row">
              <AAACETLogo college={college ?? user?.college} size="lg" />
              <div className="college-footer__brand-text">
                <h2 className="college-footer__title">{info.name}</h2>
                <div className="college-footer__brand-rule" aria-hidden="true" />
                <p className="college-footer__subtitle">Smart Campus Food Ordering System</p>
              </div>
            </div>
            <p className="college-footer__desc">
              Fresh campus meals, transparent pricing, and fast token-based collection across campus canteens.
            </p>
            {info.socialLinks.length > 0 && (
              <div className="college-footer__socials" aria-label="Official social links">
                {info.socialLinks.map((s) => (
                  <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" aria-label={s.label}>
                    {s.label}
                  </a>
                ))}
              </div>
            )}
          </div>

          <div className="college-footer__col">
            <h3 className="college-footer__heading">
              <UtensilsIcon />
              <span>Quick Links</span>
            </h3>
            <ul className="college-footer__links">
              {quickLinks.map((l) => (
                <li key={l.to + l.label}>
                  <Link to={l.to}><span className="footer-chevron" aria-hidden="true">&gt;</span>{l.label}</Link>
                </li>
              ))}
            </ul>
          </div>

          <div className="college-footer__col">
            <h3 className="college-footer__heading">
              <HeadsetIcon />
              <span>Student Support</span>
            </h3>
            <ul className="college-footer__links">
              <li><Link to="/help"><span className="footer-chevron" aria-hidden="true">&gt;</span>Help</Link></li>
              <li><Link to="/contact"><span className="footer-chevron" aria-hidden="true">&gt;</span>Contact</Link></li>
            </ul>
          </div>

          <div className="college-footer__col">
            <h3 className="college-footer__heading">
              <MapPinIcon />
              <span>Contact Us</span>
            </h3>
            <ul className="college-footer__contact">
              {addressLines.length > 0 && (
                <li>
                  <MapPinIcon />
                  <span>
                    {addressLines.map((line, i) => (
                      <span key={i}>
                        {line}
                        {i < addressLines.length - 1 ? <>, <br /></> : null}
                      </span>
                    ))}
                  </span>
                </li>
              )}
              {info.email && (
                <li>
                  <MailIcon />
                  <a href={`mailto:${info.email}`}>{info.email}</a>
                </li>
              )}
              {info.phones.length > 0 && (
                <li>
                  <PhoneIcon />
                  <span className="college-footer__phones">
                    {info.phones.map((p) => (
                      <a key={p} href={`tel:${p.replace(/[^+\d]/g, '')}`}>{p}</a>
                    ))}
                  </span>
                </li>
              )}
            </ul>
          </div>
        </div>

        <div className="college-footer__bottom">
          <p className="college-footer__copy">
            © 2026 <span className="college-footer__gold">AAACanteen</span>. All Rights Reserved.
          </p>
          <p className="college-footer__tagline">Good Food... Good Mood...</p>
        </div>
      </div>
    </footer>
  );
}

export const CollegeFooter = AAACETFooter;
