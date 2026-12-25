import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, imgUrl } from '../api';
import { useAuth, useCollege } from '../state';
import { Empty } from '../components/ui';
import './landing.css';
import HomeAuthForm from '../components/HomeAuthForm';

const LOGO = '/assets/college/aaacet-logo.png';
const DEFAULT_NAME = 'AAA College of Engineering and Technology';
const DEFAULT_ADDRESS = 'Kamarajar Educational Road, Amathur, Sivakasi – 626 005, Tamil Nadu.';

export function CanteenList({ collegeId }: { collegeId: string }) {
  const [list, setList] = useState<any[] | null>(null);
  useEffect(() => {
    api(`/colleges/${collegeId}/canteens`).then(setList).catch(() => setList([]));
  }, [collegeId]);
  if (!list) return <Empty>Loading canteens…</Empty>;
  if (!list.length) return <Empty>No canteens are open for this college yet.</Empty>;
  return (
    <div className="grid g2">
      {list.map((c) => (
        <Link key={c.id} to={`/c/${c.id}`} className="pick" aria-label={`Explore menu, ${c.name}`} >
          <div className="ph">
            {c.imageUrl ? <img src={imgUrl(c.imageUrl)} alt="" loading="lazy" /> : c.name[0]}
          </div>
          <div>
            <h3>{c.name}</h3>
            <div className="small muted">{c.location}</div>
            <div className="small">
              <span className={`status-dot ${c.isOpen ? '' : 'off'}`} />
              {c.isOpen ? 'Open for orders' : 'Closed right now'}
            </div>
          </div>
          <span className="go" aria-hidden>→</span>
        </Link>
      ))}
    </div>
  );
}

export function CanteensPage() {
  const { collegeId } = useCollege();
  return (
    <div className="page stack">
      <h1>Choose your canteen</h1>
      {collegeId ? <CanteenList collegeId={collegeId} /> : <Empty>Loading…</Empty>}
    </div>
  );
}

export default function Landing() {
  const { collegeId, select } = useCollege();
  const { user, loading } = useAuth();
  const navigate = useNavigate();
  const [colleges, setColleges] = useState<any[] | null>(null);

  useEffect(() => {
    api('/colleges').then(setColleges).catch(() => setColleges([]));
  }, []);

  // Logged-in users go straight to their dashboard.
  useEffect(() => {
    if (!loading && user) {
      const roles = user.roles ?? [];
      navigate(
        roles.includes('SUPER_ADMIN') ? '/super'
          : roles.includes('COLLEGE_ADMIN') ? '/admin'
          : '/home',
        { replace: true },
      );
    }
  }, [loading, user, navigate]);

  // Select the college automatically so canteens are ready after login.
  useEffect(() => {
    if (!collegeId && colleges?.length) select(colleges[0].id, colleges[0].theme);
  }, [collegeId, colleges, select]);

  if (loading || user) return <Empty>Loading…</Empty>;

  const college = colleges?.find((c) => c.id === collegeId) ?? colleges?.[0];
  const name = college?.name ?? DEFAULT_NAME;
  const address = college?.address ?? DEFAULT_ADDRESS;

  return (
    <div className="landing">
      <aside className="landing-left" style={{ color: '#0b2247', textAlign: 'center' }}>
        <img
          className="landing-logo"
          src={college?.logoUrl ? imgUrl(college.logoUrl) : LOGO}
          alt={`${name} logo`}
        />
        <h2 style={{ margin: '12px 0 0', color: '#0b2247', fontFamily: 'Georgia, serif', fontWeight: 700, maxWidth: 360 }}>
          {name}
        </h2>
        <p className="landing-tag" style={{ color: '#0b2247' }}>Smart canteen ordering</p>
      </aside>

      <section className="landing-right">
        <div style={{ marginBottom: '24px' }}>
          <h1 className="landing-title" style={{ color: var(--primary), fontWeight: 700, margin: '0 0 .5em' }}>
            {name}
          </h1>
          <p className="landing-address" style={{ margin: '0', color: var(--muted), fontSize: '0.95rem' }}>
            {address}
          </p>
        </div>
        <HomeAuthForm />
      </section>
    </div>
  );
}