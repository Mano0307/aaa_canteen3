import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, imgUrl } from '../api';
import { getGuestSession, useAuth, useCollege } from '../state';
import { Empty } from '../components/ui';
import { Register } from './Auth';
import { ActiveOrderBanner } from '../components/ActiveOrderBanner';

export function CanteenList({ collegeId }: { collegeId: string }) {
  const [list, setList] = useState<any[] | null>(null);
  useEffect(() => {
    api(`/colleges/${collegeId}/canteens`).then(setList).catch(() => setList([]));
  }, [collegeId]);
  if (!list) return <Empty>Loading canteens…</Empty>;
  if (!list.length) return <Empty>No canteens are open for this college yet.</Empty>;
  const guest = getGuestSession();
  return (
    <div className="grid g2">
      {list.map((c) => (
        <Link
          key={c.id}
          to={guest ? `/guest/dashboard/${c.id}` : `/c/${c.id}`}
          className="pick"
          aria-label={`Explore menu, ${c.name}`}
        >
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

  if (localStorage.getItem('aaac_guest_session_id')) {
    return (
      <>
        <ActiveOrderBanner />
        <CanteensPage />
      </>
    );
  }

  return (
    <>
      <ActiveOrderBanner />
      <Register />
    </>
  );
}