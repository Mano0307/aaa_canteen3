import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, errMsg, imgUrl, rupees, when } from '../api';
import { getGuestSession, guestOrdersKey, hasRole, roleLabel, useAuth, useCart, useCollege, useLive, useToast } from '../state';
import { AppShell } from '../components/Layouts';
import { CollegeBranding } from '../components/CollegeBranding';
import { Empty, ErrorBox, Field, FoodCard, FoodImage, OrderLines, StatusBadge } from '../components/ui';

export function CartPage() {
  const c = useCart();

  if (!c.lines.length) {
    return (
      <div className="page" style={{ maxWidth: 520 }}>
        <div className="card center stack">
          <h1 style={{ margin: 0 }}>Your cart is empty</h1>
          <p className="muted" style={{ margin: 0 }}>Pick something from a canteen menu.</p>
          <div><Link className="btn" to="/home">Browse menu</Link></div>
        </div>
      </div>
    );
  }
  return (
    <div className="page" style={{ maxWidth: 720 }}>
      <div className="stack" style={{ gap: 8, marginBottom: 14 }}>
        <h1 style={{ margin: 0 }}>Your cart</h1>
        <p className="muted" style={{ margin: 0 }}>From {c.canteenName}</p>
      </div>
      <div className="card cart-card stack">
        {c.lines.map((l) => (
          <div key={l.foodItemId} className="cart-item">
            <div className="cart-thumb">
              <FoodImage name={l.name} src={l.imageUrl} />
            </div>
            <div className="cart-item__info">
              <b>{l.name}</b>
              <div className="small muted">{rupees(l.price)} each</div>
            </div>
            <div className="cart-item__actions">
              <span className="small muted">Qty {l.quantity}</span>
              <b className="cart-item__total">{rupees(l.price * l.quantity)}</b>
              <button className="btn sm ghost" onClick={() => c.remove(l.foodItemId)} aria-label={`Remove ${l.name}`}>Remove</button>
            </div>
          </div>
        ))}
        <div className="line"><span>Subtotal</span><span>{rupees(c.subtotal)}</span></div>
        <div className="line"><b>Total</b><b>{rupees(c.subtotal)}</b></div>
        <div className="row between" style={{ paddingTop: 4 }}>
          <Link className="btn ghost" to="/home">Add more</Link>
          <Link className="btn red" to="/checkout">Checkout</Link>
        </div>
      </div>
    </div>
  );
}

export function Checkout() {
  const { user } = useAuth(); const cart = useCart(); const nav = useNavigate(); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const customer = hasRole(user, 'STUDENT', 'TEACHER'); const staffOnly = !!user && !customer;
  const guestSession = !customer ? getGuestSession() : null;
  const [name, setName] = useState(guestSession?.name ?? ''); const [phone, setPhone] = useState('');
  const [pickup, setPickup] = useState(''); const [pay, setPay] = useState<'CASH' | 'UPI'>('CASH'); const [notes, setNotes] = useState('');
  useEffect(() => { if (user) { setName(user.fullName); setPhone(user.phone ?? ''); } }, [user]);
  if (!cart.lines.length) return <div className="page"><Empty>Your cart is empty. <Link to="/canteens">Browse menu</Link></Empty></div>;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr('');
    const cleanName = name.trim();
    const cleanPhone = phone.replace(/\D/g, '');
    if (!customer) {
      if (!cleanName) { setErr('Please enter your name.'); return; }
      if (!cleanPhone) { setErr('Please enter your phone number.'); return; }
      if (!/^\d{10}$/.test(cleanPhone)) { setErr('Please enter a valid 10-digit mobile number.'); return; }
    }
    setBusy(true);
    try {
      const body: any = { canteenId: cart.canteenId, items: cart.lines.map((l) => ({ foodItemId: l.foodItemId, quantity: l.quantity })), paymentMethod: pay, notes: notes || undefined, pickupTime: pickup ? new Date(pickup).toISOString() : undefined };
      if (!customer) {
        body.guest = { name: cleanName, phone: cleanPhone };
      }
      const o = await api('/orders', { body });
      if (!customer) { const gk = guestOrdersKey(user?.id); const g = JSON.parse(localStorage.getItem(gk) || '[]'); localStorage.setItem(gk, JSON.stringify([{ id: o.id, orderNo: o.orderNo, phone: cleanPhone }, ...g].slice(0, 10))); }
      cart.clear(); nav(`/orders/${o.id}${customer ? '' : `?phone=${encodeURIComponent(cleanPhone)}`}`);
    } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
  };
  return (
    <div className="page"><h1>Checkout</h1>
      <div className="grid g2">
        <form className="card stack" onSubmit={submit}>
          {staffOnly && <div className="notice">You are signed in as staff. Customer orders are placed as a guest; use the Counter screen for walk-in billing.</div>}
          <ErrorBox msg={err} />
          <Field label={customer ? 'Name' : 'Your Name'}><input required value={name} onChange={(e) => setName(e.target.value)} readOnly={customer} /></Field>
          {customer ? (
            <Field label="Phone number"><input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} readOnly={!!user?.phone} /></Field>
          ) : (
            <Field label="Phone Number">
              <input
                type="tel"
                inputMode="numeric"
                maxLength={10}
                required
                placeholder="Enter your 10-digit mobile number"
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
              />
            </Field>
          )}
          <Field label="Pickup time (optional — leave empty for as soon as ready)"><input type="datetime-local" value={pickup} onChange={(e) => setPickup(e.target.value)} /></Field>
          <Field label="Payment method"><select value={pay} onChange={(e) => setPay(e.target.value as any)}><option value="CASH">Cash at the counter</option><option value="UPI">UPI (demo mode)</option></select></Field>
          {pay === 'UPI' && <div className="notice">UPI is in <b>demo mode</b>: it marks the order paid for testing only and moves no real money.</div>}
          <Field label="Notes for the kitchen (optional)"><textarea maxLength={200} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          <button className="btn red block" disabled={busy}>{busy ? 'Placing order…' : `Confirm order · ${rupees(cart.subtotal)}`}</button>
        </form>
        <div className="card stack"><h2>Order summary</h2><div className="small muted">{cart.canteenName}</div>
          {cart.lines.map((l) => <div className="line" key={l.foodItemId}><span>{l.quantity} × {l.name}</span><span>{rupees(l.quantity * l.price)}</span></div>)}
          <div className="line"><b>Total</b><b>{rupees(cart.subtotal)}</b></div></div>
      </div>
    </div>
  );
}

const STEPS: [string, string][] = [['PLACED', 'Order placed'], ['ACCEPTED', 'Order accepted'], ['PREPARING', 'Preparing'], ['READY', 'Ready for pickup'], ['COLLECTED', 'Collected']];
const stampKey: Record<string, string> = { PLACED: 'placedAt', ACCEPTED: 'acceptedAt', PREPARING: 'preparingAt', READY: 'readyAt', COLLECTED: 'collectedAt' };
export function Timeline({ o }: { o: any }) {
  if (o.status === 'CANCELLED') return <div className="result bad">This order was cancelled{o.cancelledAt ? ` at ${when(o.cancelledAt)}` : ''}. Any reserved items were returned to the menu.</div>;
  const idx = STEPS.findIndex(([k]) => k === o.status);
  return <ol className="timeline">{STEPS.map(([k, label], i) => <li key={k} className={i < idx || o.status === 'COLLECTED' ? 'done' : i === idx ? 'now' : ''}><span className="pt">{i < idx || o.status === 'COLLECTED' ? '✓' : ''}</span>{label}{o[stampKey[k]] && <span className="small muted"> · {when(o[stampKey[k]])}</span>}</li>)}</ol>;
}

export function OrderView() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const phone = sp.get('phone') ?? undefined;
  const { user } = useAuth();
  const toast = useToast();
  const [o, setO] = useState<any>(null);
  const [err, setErr] = useState('');
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState('');
  const [fbBusy, setFbBusy] = useState(false);

  const load = useCallback(
    () =>
      api(`/orders/${id}`, { query: { phone } })
        .then((data) => {
          setO(data);
          setLastUpdated(new Date());
        })
        .catch((e) => setErr(e.message)),
    [id, phone],
  );

  const isFinal = o?.status === 'COLLECTED' || o?.status === 'CANCELLED';

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (isFinal) return;
    const t = setInterval(load, 8000);
    return () => clearInterval(t);
  }, [load, isFinal]);

  useLive(load, !!user && !isFinal, 60000);

  const act = async (fn: () => Promise<any>, msg: string) => {
    try {
      await fn();
      toast(msg);
      load();
    } catch (e) {
      toast(errMsg(e), 'err');
    }
  };

  const submitFeedback = async (e: FormEvent) => {
    e.preventDefault();
    setFbBusy(true);
    try {
      await api(`/orders/${o.id}/feedback`, {
        body: { rating, comment: comment.trim() || undefined },
        query: { phone },
      });
      toast('Thank you for your feedback');
      load();
    } catch (x) {
      toast(errMsg(x), 'err');
    } finally {
      setFbBusy(false);
    }
  };

  if (err) return <div className="page"><div className="error">{err}</div></div>;
  if (!o) return <div className="page"><Empty>Loading order…</Empty></div>;
  return (
    <div className="page">
      <div className="row between">
        <div>
          <h1 style={{ margin: 0 }}>Order {o.orderNo}</h1>
          {lastUpdated && (
            <div className="small muted">Last updated: {lastUpdated.toLocaleTimeString()}</div>
          )}
        </div>
        <StatusBadge s={o.status} />
      </div>
      <div className="grid g2" style={{ marginTop: 18 }}>
        <div className="card stack token">
          {o.status !== 'CANCELLED' && o.tokenCode ? (
            <>
              <div className="small muted">Show this token at {o.canteenName}</div>
              <div className="code" aria-label={`Token ${o.tokenCode.split('').join(' ')}`}>{o.tokenCode}</div>
              {o.qr && <img src={o.qr} alt={`QR code for token ${o.tokenCode}`} />}
              <div className="small muted">
                {o.tokenStatus === 'COLLECTED' ? 'This token has been used.' : 'One-time token: it stops working once collected.'}
              </div>
            </>
          ) : (
            <div className="muted">No active token.</div>
          )}
        </div>
        <div className="card stack">
          <h2>Progress</h2>
          <Timeline o={o} />
        </div>
        <div className="card stack">
          <h2>Items</h2>
          <div className="small muted">
            {o.canteenName}
            {o.pickupTime ? ` · pickup ${new Date(o.pickupTime).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : ''}
          </div>
          <OrderLines o={o} />
          <div className="row">
            <span>Payment:</span>
            <StatusBadge s={o.payment?.status} />
            <span className="small muted">{o.payment?.method}</span>
          </div>
          {o.payment?.isDemo && o.payment.status === 'PAID' && (
            <div className="notice">DEMO payment — not a real transaction.</div>
          )}
          <div className="row">
            {o.payment?.method === 'UPI' && o.payment.status === 'PENDING' && o.status !== 'CANCELLED' && (
              <button className="btn" onClick={() => act(() => api(`/orders/${o.id}/demo-pay`, { body: {}, query: { phone } }), 'Demo payment recorded')}>
                Pay with UPI (demo)
              </button>
            )}
            {o.payment?.method === 'CASH' && o.payment.status === 'PENDING' && o.status !== 'CANCELLED' && (
              <span className="notice">Pay cash at the counter to collect.</span>
            )}
            {(o.status === 'PLACED' || o.status === 'ACCEPTED') && (
              <button className="btn ghost" onClick={() => confirm('Cancel this order?') && act(() => api(`/orders/${o.id}/cancel`, { body: {}, query: { phone } }), 'Order cancelled')}>
                Cancel order
              </button>
            )}
          </div>
        </div>

        {o.status === 'COLLECTED' && (
          <div className="card stack">
            <h2>Feedback</h2>
            {o.feedback ? (
              <div className="stack">
                <div className="notice">Thank you for your feedback</div>
                <div><b>Rating:</b> {'★'.repeat(o.feedback.rating)}{'☆'.repeat(5 - o.feedback.rating)} ({o.feedback.rating}/5)</div>
                {o.feedback.comment && <p className="muted" style={{ margin: 0 }}>{o.feedback.comment}</p>}
              </div>
            ) : (
              <form className="stack" onSubmit={submitFeedback}>
                <div className="row" role="group" aria-label="Rating">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      className={`cat ${rating === n ? 'on' : ''}`}
                      onClick={() => setRating(n)}
                      aria-label={`${n} star${n > 1 ? 's' : ''}`}
                    >
                      {n} ★
                    </button>
                  ))}
                </div>
                <Field label="Comment (optional)">
                  <textarea maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="How was your food?" />
                </Field>
                <button className="btn" disabled={fbBusy}>{fbBusy ? 'Submitting…' : 'Submit feedback'}</button>
              </form>
            )}
          </div>
        )}
      </div>
      {!user && <p className="muted small">Bookmark this page, or use <Link to="/track">Track order</Link> with your order number and phone.</p>}
    </div>
  );
}

export function TrackPage() {
  const { user } = useAuth();
  const nav = useNavigate(); const [orderNo, setNo] = useState(''); const [phone, setPhone] = useState(''); const [err, setErr] = useState('');
  const saved: any[] = JSON.parse(localStorage.getItem(guestOrdersKey(user?.id)) || '[]');
  const go = async (e: FormEvent) => { e.preventDefault(); try { const o = await api('/orders/track', { query: { orderNo, phone } }); nav(`/orders/${o.id}?phone=${encodeURIComponent(phone)}`); } catch (x) { setErr(errMsg(x)); } };
  return (
    <div className="page" style={{ maxWidth: 520 }}>
      <form className="card stack" onSubmit={go}><h1 style={{ fontSize: '1.8rem' }}>Track your order</h1><ErrorBox msg={err} />
        <Field label="Order number (e.g. AAA-261214-1001)"><input required value={orderNo} onChange={(e) => setNo(e.target.value)} /></Field>
        <Field label="Phone number used for the order"><input type="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <button className="btn block">Track order</button></form>
      {saved.length > 0 && <div className="card stack" style={{ marginTop: 18 }}><h3>Recent orders on this device</h3>{saved.map((s) => <Link key={s.id} to={`/orders/${s.id}?phone=${encodeURIComponent(s.phone)}`}>{s.orderNo}</Link>)}</div>}
    </div>
  );
}

export function MyOrders() {
  const { user } = useAuth();
  const [sp] = useSearchParams();
  const [rows, setRows] = useState<any[] | null>(null);
  const load = useCallback(() => api('/orders/mine').then(setRows).catch(() => setRows([])), []);
  useEffect(() => { load(); }, [load]);
  useLive(load, !!user, 30000);
  const showNoActive = sp.get('empty') === '1' && rows !== null && !rows.some((o) => !['COLLECTED', 'CANCELLED'].includes(o.status));
  return (
    <AppShell title="My orders">
      {showNoActive && <div className="notice" style={{ marginBottom: 14 }}>No active order.</div>}
      {!rows ? <Empty>Loading…</Empty> : !rows.length ? <Empty>You have not placed any orders yet. <Link to="/home">Order food</Link></Empty> :
        <div className="grid g2">{rows.map((o) => <Link key={o.id} to={`/orders/${o.id}`} className="ordercard" style={{ textDecoration: 'none', color: 'inherit' }}><div className="row between"><b>{o.orderNo}</b><StatusBadge s={o.status} /></div><div className="small muted">{o.canteenName} · {new Date(o.placedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</div>
          <div>{o.items.map((i: any) => `${i.quantity} × ${i.nameSnapshot}`).join(', ')}</div><div className="row between"><b>{rupees(o.total)}</b><StatusBadge s={o.payment?.status} /></div></Link>)}</div>}
    </AppShell>
  );
}

export function CustomerHome() {
  const { user } = useAuth();
  const cart = useCart();
  const toast = useToast();
  const [canteens, setCanteens] = useState<any[]>([]);
  const [sel, setSel] = useState('');
  const [menu, setMenu] = useState<any>(null);
  const [orders, setOrders] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [diet, setDiet] = useState<'ALL' | 'VEG' | 'NON_VEG'>('ALL');
  const [notes, setNotes] = useState<any[]>([]);

  useEffect(() => {
    if (user?.collegeId) api(`/colleges/${user.collegeId}/canteens`).then((c) => { setCanteens(c); setSel(c[0]?.id ?? ''); });
    api('/notifications').then(setNotes).catch(() => {});
  }, [user]);

  const loadMenu = useCallback(() => {
    if (sel) api(`/canteens/${sel}/menu`, { query: { search: q } }).then(setMenu);
  }, [sel, q]);
  useEffect(() => { loadMenu(); }, [loadMenu]);
  useLive(loadMenu, !!sel, 15000);

  const loadOrders = useCallback(() => api('/orders/mine').then(setOrders).catch(() => {}), []);
  useEffect(() => { loadOrders(); }, [loadOrders]);
  useLive(loadOrders, true, 30000);

  const active = orders.find((o) => !['COLLECTED', 'CANCELLED'].includes(o.status));
  const dashboardTitle = hasRole(user, 'TEACHER') && !hasRole(user, 'STUDENT') ? 'Faculty Dashboard' : 'Student Dashboard';

  const filteredItems = (menu?.items ?? []).filter((i: any) => {
    if (diet === 'VEG') return i.isVeg === true;
    if (diet === 'NON_VEG') return i.isVeg === false;
    return true;
  });

  const grouped = new Map<string, any[]>();
  filteredItems.forEach((i: any) => {
    const k = i.categoryName ?? 'Other';
    grouped.set(k, [...(grouped.get(k) ?? []), i]);
  });

  const addItem = (i: any) => {
    if (menu && cart.add({ id: menu.canteen.id, name: menu.canteen.name }, { foodItemId: i.id, name: i.name, price: Number(i.price), imageUrl: i.imageUrl })) {
      toast(`${i.name} added`);
    }
  };

  return (
    <AppShell title={dashboardTitle}>
      <div className="stack">
        <div className="card hero-banner" style={{ background: 'linear-gradient(120deg, var(--surface), var(--white))' }}>
          <p className="script" style={{ fontFamily: 'var(--script)', fontSize: '1.8rem', margin: 0, color: 'var(--navy)' }}>
            Welcome, {user?.fullName.split(' ')[0]} — Good food, less waiting.
          </p>
          <h1>Order online. Track it. Collect with your token.</h1>
          <div className="row">
            <a href="#menu" className="btn red">Order food</a>
            <Link to="/orders" className="btn ghost">My orders</Link>
          </div>
        </div>

        <div className="row" style={{ alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <div className="search" style={{ flex: 1, minWidth: 220 }}>
            <input type="search" placeholder="Search food items…" aria-label="Search food" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="cats" role="group" aria-label="Dietary filter">
            <button type="button" className={`cat ${diet === 'ALL' ? 'on' : ''}`} onClick={() => setDiet('ALL')}>All</button>
            <button type="button" className={`cat ${diet === 'VEG' ? 'on' : ''}`} onClick={() => setDiet('VEG')}>Veg</button>
            <button type="button" className={`cat ${diet === 'NON_VEG' ? 'on' : ''}`} onClick={() => setDiet('NON_VEG')}>Non-veg</button>
          </div>
        </div>

        {canteens.length > 1 && (
          <div className="cats">
            {canteens.map((c) => (
              <button key={c.id} className={`cat ${sel === c.id ? 'on' : ''}`} onClick={() => setSel(c.id)}>{c.name}</button>
            ))}
          </div>
        )}

        <div id="menu" className="stack">
          <div className="row between">
            <h2 style={{ margin: 0 }}>Today’s menu</h2>
          </div>
          <div className="board">
            {!menu ? (
              <Empty>Loading…</Empty>
            ) : !filteredItems.length ? (
              <Empty>Nothing matches your filter.</Empty>
            ) : (
              [...grouped].map(([name, items]) => (
                <section key={name}>
                  <div className="chalk-cat">{name}</div>
                  <div className="bfoods">
                    {items.map((i: any) => {
                      const line = cart.canteenId === menu.canteen.id ? cart.lines.find((l) => l.foodItemId === i.id) : undefined;
                      return (
                        <FoodCard
                          key={i.id}
                          item={i}
                          board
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
          </div>

          <div className="card stack">
            <h2 style={{ margin: 0 }}>Notices</h2>
            {!notes.length ? <Empty>No notices.</Empty> : notes.slice(0, 5).map((n) => (
              <div key={n.id} className="line">
                <span>{n.title}</span>
                <span className="small muted">{new Date(n.createdAt).toLocaleDateString()}</span>
              </div>
            ))}
          </div>
        </div>
        {cart.count > 0 && (
          <div className="cartbar">
            <span><b>{cart.count}</b> item{cart.count > 1 ? 's' : ''} · {rupees(cart.subtotal)}</span>
            <Link className="btn red" to="/cart">View cart</Link>
          </div>
        )}
      </div>
    </AppShell>
  );
}

export function Notifications() {
  const [rows, setRows] = useState<any[] | null>(null); const load = () => api('/notifications').then(setRows).catch(() => setRows([])); useEffect(() => { load(); }, []);
  return <AppShell title="Notifications">{!rows ? <Empty>Loading…</Empty> : !rows.length ? <Empty>You’re all caught up.</Empty> : <div className="card stack">{rows.map((n) => <div key={n.id} className="line"><div><b>{n.title}</b><div className="small muted">{n.body}</div></div>{n.userId && !n.isRead && <button className="btn sm ghost" onClick={() => api(`/notifications/${n.id}/read`, { body: {} }).then(load)}>Mark read</button>}</div>)}</div>}</AppShell>;
}

export function Profile() {
  const { user, refresh } = useAuth(); const toast = useToast(); const [f, setF] = useState({ fullName: user?.fullName ?? '', phone: user?.phone ?? '' });
  const save = async (e: FormEvent) => { e.preventDefault(); try { await api('/auth/me', { method: 'PUT', body: f }); await refresh(); toast('Profile saved'); } catch (x) { toast(errMsg(x), 'err'); } };
  const profileTitle = hasRole(user, 'TEACHER') && !hasRole(user, 'STUDENT') ? 'Faculty Profile' : 'Profile';
  return <AppShell title={profileTitle}><form className="card stack" style={{ maxWidth: 560 }} onSubmit={save}><CollegeBranding college={user?.college} size="md" showAddress /><hr className="soft-rule" /><Field label="Full name"><input value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></Field><Field label="Phone number"><input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
    <div className="small muted">Email: {user?.email} · Role: {user?.roles.map((r) => roleLabel(r)).join(', ')}</div><button className="btn">Save changes</button></form></AppShell>;
}
