import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { api, rupees } from '../api';
import { clearGuestSession, getGuestSession, setGuestSession, useCart, useCollege, useLive, useToast } from '../state';
import { AAACETLogo } from '../components/CollegeBranding';
import { Empty, FoodCard } from '../components/ui';

export default function GuestDashboard() {
  const { canteenId: paramCanteenId } = useParams();
  const nav = useNavigate();
  const cart = useCart();
  const toast = useToast();
  const { collegeId, select } = useCollege();

  const guest = getGuestSession();
  const activeCanteenId = paramCanteenId ?? guest?.canteenId ?? '';

  const [data, setData] = useState<any>(null);
  const [cats, setCats] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [err, setErr] = useState('');

  if (!guest) {
    return <Navigate to="/register?role=student" replace />;
  }

  const load = useCallback(() => {
    if (!activeCanteenId) return;
    api(`/canteens/${activeCanteenId}/menu`, { query: { search: q.trim(), categoryId: cat } })
      .then((res) => {
        setData(res);
        setErr('');
        if (res?.canteen) {
          setGuestSession({
            ...guest,
            canteenId: res.canteen.id,
            canteenName: res.canteen.name,
          });
        }
      })
      .catch((e) => setErr(e.message || 'Could not load menu.'));
  }, [activeCanteenId, q, cat]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const t = setTimeout(load, 150);
    return () => clearTimeout(t);
  }, [load]);

  useLive(load, !!activeCanteenId, 15000);

  useEffect(() => {
    const cid = data?.canteen?.collegeId;
    if (cid) {
      api(`/colleges/${cid}/categories`).then(setCats).catch(() => {});
      if (cid !== collegeId) {
        api(`/colleges/${cid}`).then((c) => select(c.id, c.theme)).catch(() => {});
      }
    }
  }, [data?.canteen?.collegeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const grouped = useMemo(() => {
    const m = new Map<string, any[]>();
    (data?.items ?? []).forEach((i: any) => {
      const k = i.categoryName ?? 'Other';
      m.set(k, [...(m.get(k) ?? []), i]);
    });
    return [...m];
  }, [data]);

  const handleExitGuest = () => {
    if (!confirm('Exit Guest Mode? Your guest session and cart will be cleared.')) return;
    cart.clear();
    clearGuestSession();
    nav('/', { replace: true });
  };

  if (!activeCanteenId) {
    return <Navigate to="/canteens" replace />;
  }

  const canteenName = data?.canteen?.name ?? guest.canteenName ?? 'Selected Canteen';

  const addItem = (i: any) => {
    if (
      data?.canteen &&
      cart.add(
        { id: data.canteen.id, name: data.canteen.name },
        { foodItemId: i.id, name: i.name, price: Number(i.price), imageUrl: i.imageUrl },
      )
    ) {
      toast(`${i.name} added to cart`);
    }
  };

  return (
    <div className="public-shell">
      <header className="college-header">
        <div className="college-banner" style={{ backgroundColor: 'var(--navy)' }}>
          <div className="college-banner__inner">
            <div className="row" style={{ gap: 12 }}>
              <AAACETLogo college={null} size="md" />
              <div>
                <div style={{ fontWeight: 800, color: '#fff', fontSize: '1.05rem' }}>
                  AAA College of Engineering and Technology
                </div>
                <div className="row" style={{ gap: 8, marginTop: 4 }}>
                  <span className="badge blue">GUEST MODE</span>
                  <span className="small" style={{ color: 'var(--gold)', fontWeight: 700 }}>
                    {guest.name} · {canteenName}
                  </span>
                </div>
              </div>
            </div>

            <div className="college-banner__actions">
              <Link to="/cart" className="btn sm ghost">
                Cart{cart.count > 0 ? ` (${cart.count})` : ''}
              </Link>
              <Link to="/track" className="btn sm ghost">Track Order</Link>
              <Link to="/canteens" className="btn sm ghost">Switch Canteen</Link>
              <button type="button" className="btn sm red" onClick={handleExitGuest}>
                Exit Guest Mode
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="public-main page stack">
        <div className="card hero-banner" style={{ background: 'linear-gradient(120deg, var(--surface), var(--white))' }}>
          <h1 style={{ margin: 0 }}>Welcome, {guest.name}!</h1>
          <p className="muted" style={{ margin: '6px 0 0' }}>
            Explore our canteen menu and order your favourite food. · <b>{canteenName}</b>
          </p>
        </div>

        <div className="search">
          <input
            type="search"
            placeholder="Search food items…"
            aria-label="Search food"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>

        <div className="cats" role="group" aria-label="Categories">
          <button type="button" className={`cat ${cat === '' ? 'on' : ''}`} onClick={() => setCat('')}>
            All items
          </button>
          {cats.map((k) => (
            <button key={k.id} type="button" className={`cat ${cat === k.id ? 'on' : ''}`} onClick={() => setCat(k.id)}>
              {k.name}
            </button>
          ))}
        </div>

        {err ? (
          <div className="error">{err}</div>
        ) : !data ? (
          <Empty>Loading menu…</Empty>
        ) : !data.items.length ? (
          <Empty>{q ? `No items match “${q}”.` : 'Nothing is published on this menu yet.'}</Empty>
        ) : (
          grouped.map(([name, items]) => (
            <section key={name} className="stack">
              <h2 style={{ margin: 0 }}>{name}</h2>
              <div className="foods">
                {items.map((i: any) => {
                  const line = cart.canteenId === data.canteen.id ? cart.lines.find((l) => l.foodItemId === i.id) : undefined;
                  return (
                    <FoodCard
                      key={i.id}
                      item={i}
                      qty={line?.quantity ?? 0}
                      onAdd={addItem}
                      onSetQty={(qty) => cart.setQty(i.id, qty)}
                    />
                  );
                })}
              </div>
            </section>
          ))
        )}

        {cart.count > 0 && (
          <div className="cartbar">
            <span><b>{cart.count}</b> item{cart.count > 1 ? 's' : ''} · {rupees(cart.subtotal)}</span>
            <Link className="btn red" to="/cart">View cart</Link>
          </div>
        )}
      </main>
    </div>
  );
}
