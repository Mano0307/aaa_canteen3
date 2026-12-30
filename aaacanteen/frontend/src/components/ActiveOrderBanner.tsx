import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { dropActive, readActive, type ActiveOrderEntry } from '../lib/guestSession';

export function ActiveOrderBanner() {
  const [active, setActive] = useState<ActiveOrderEntry | null>(() => readActive()[0] ?? null);

  useEffect(() => {
    const refresh = () => {
      const entries = readActive();
      if (!entries.length) {
        setActive(null);
        return;
      }
      const first = entries[0];
      setActive(first);
      api<any>(`/guest/track/${first.slug}`)
        .then((o) => setActive({ ...first, status: o.statusLabel || o.status }))
        .catch(() => {
          dropActive(first.slug);
          setActive(readActive()[0] ?? null);
        });
    };
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, []);

  if (!active) return null;

  return (
    <div
      role="region"
      aria-label="Active order"
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 40,
        background: '#14265C',
        color: '#fff',
        padding: '10px 16px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        flexWrap: 'wrap',
      }}
    >
      <span>
        Order <b>{active.orderNo}</b>
        {active.status ? ` · ${active.status}` : ''}
      </span>
      <Link className="btn" to={`/track/${active.slug}`} style={{ background: '#fff', color: '#14265C' }}>
        View Active Order
      </Link>
    </div>
  );
}
