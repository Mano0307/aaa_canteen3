import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, imgUrl } from '../api';
import { useCollege } from '../state';
import { AAACETLogo, CollegeBranding } from '../components/CollegeBranding';
import { Empty } from '../components/ui';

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
        <Link key={c.id} to={`/c/${c.id}`} className="pick" aria-label={`Explore menu, ${c.name}`}>
          <div className="ph">{c.imageUrl ? <img src={imgUrl(c.imageUrl)} alt="" loading="lazy" /> : c.name[0]}</div>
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
  const [college, setCollege] = useState<any>(null);
  useEffect(() => {
    if (collegeId) api(`/colleges/${collegeId}`).then(setCollege).catch(() => setCollege(null));
    else setCollege(null);
  }, [collegeId]);

  return (
    <div className="page stack">
      {college && <CollegeBranding college={college} size="md" showAddress />}
      <h1>Choose your canteen</h1>
      {collegeId ? (
        <CanteenList collegeId={collegeId} />
      ) : (
        <div className="card center">
          <p>Select your college first.</p>
          <Link className="btn" to="/">Select college</Link>
        </div>
      )}
    </div>
  );
}

export default function Landing() {
  const { collegeId, select } = useCollege();
  const [colleges, setColleges] = useState<any[] | null>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    api('/colleges').then(setColleges).catch(() => setColleges([]));
  }, []);

  const current = colleges?.find((c) => c.id === collegeId);
  const filtered = (colleges ?? []).filter((c) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return c.name.toLowerCase().includes(q) || (c.code ?? '').toLowerCase().includes(q);
  });

  if (!current) {
    return (
      <div className="page college-select-page">
        <div className="card college-selector-card stack">
          <div className="center stack" style={{ gap: 6 }}>
            <h1 style={{ margin: 0, fontSize: 'clamp(1.5rem, 3vw, 2rem)' }}>Select your institution</h1>
            <p className="muted small" style={{ margin: 0 }}>
              Search and choose your college to browse campus canteens and order food.
            </p>
          </div>
          <div className="college-selector">
            <input
              type="search"
              aria-label="Select your institution"
              placeholder="Type college name or code (e.g. AAA)..."
              value={query}
              onFocus={() => setOpen(true)}
              onChange={(e) => {
                setQuery(e.target.value);
                setOpen(true);
              }}
            />
            {(open || query.trim().length > 0) && (
              <div className="college-selector__list" role="listbox" aria-label="Matching institutions">
                {!colleges ? (
                  <div className="small muted" style={{ padding: 12 }}>Loading institutions…</div>
                ) : !filtered.length ? (
                  <div className="small muted" style={{ padding: 12 }}>No matching institution found.</div>
                ) : (
                  filtered.map((c) => (
                    <button
                      type="button"
                      key={c.id}
                      role="option"
                      aria-selected={false}
                      className="college-selector__item"
                      onClick={() => {
                        select(c.id, c.theme);
                        setOpen(false);
                      }}
                    >
                      <AAACETLogo college={c} size="sm" />
                      <div className="college-selector__meta">
                        <b>{c.name} ({c.code})</b>
                        {c.emailDomain && <span className="small muted">@{c.emailDomain}</span>}
                      </div>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page stack">
      <div className="card soft row between">
        <CollegeBranding college={current} size="md" showAddress subtitle="Selected college" />
        <button
          className="btn sm ghost"
          onClick={() => {
            localStorage.removeItem('aaac_college');
            location.reload();
          }}
        >
          Change college
        </button>
      </div>
      <h2 style={{ margin: 0 }}>Choose your canteen</h2>
      <CanteenList collegeId={current.id} />
    </div>
  );
}
