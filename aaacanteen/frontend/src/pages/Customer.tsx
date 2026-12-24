import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, errMsg, imgUrl, rupees, when } from '../api';
import { hasRole, roleLabel, useAuth, useCart, useLive, useToast } from '../state';
import { AppShell } from '../components/Layouts';
import { CollegeBranding } from '../components/CollegeBranding';
import { Empty, ErrorBox, Field, FoodImage, OrderLines, Qty, StatusBadge } from '../components/ui';

export function CartPage() {
  const c = useCart();
  if (!c.lines.length) {
    return (
      <div className="page" style={{ maxWidth: 520 }}>
        <div className="card center stack">
          <h1 style={{ margin: 0 }}>Your cart is empty</h1>
          <p className="muted" style={{ margin: 0 }}>Pick something from a canteen menu.</p>
          <div><Link className="btn" to="/canteens">Browse menu</Link></div>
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
              <Qty q={l.quantity} set={(n) => c.setQty(l.foodItemId, n)} />
              <b className="cart-item__total">{rupees(l.price * l.quantity)}</b>
              <button className="btn sm ghost" onClick={() => c.remove(l.foodItemId)} aria-label={`Remove ${l.name}`}>Remove</button>
            </div>
          </div>
        ))}
        <div className="line"><span>Subtotal</span><span>{rupees(c.subtotal)}</span></div>
        <div className="line"><b>Total</b><b>{rupees(c.subtotal)}</b></div>
        <div className="row between" style={{ paddingTop: 4 }}>
          <Link className="btn ghost" to={`/c/${c.canteenId}`}>Add more</Link>
          <Link className="btn red" to="/checkout">Checkout</Link>
        </div>
      </div>
    </div>
  );
}

export function Checkout() {
  const { user } = useAuth(); const cart = useCart(); const nav = useNavigate(); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const checkoutAttempt = useRef<{ payload: string; key: string } | null>(null);
  const customer = hasRole(user, 'STUDENT', 'TEACHER'); const staffOnly = !!user && !customer;
  const [name, setName] = useState(''); const [phone, setPhone] = useState(''); const [pickup, setPickup] = useState(''); const [pay, setPay] = useState<'CASH' | 'UPI'>('CASH'); const [notes, setNotes] = useState('');
  useEffect(() => { if (user) { setName(user.fullName); setPhone(user.phone ?? ''); } }, [user]);
  if (!cart.lines.length) return <div className="page"><Empty>Your cart is empty. <Link to="/canteens">Browse menu</Link></Empty></div>;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const body: any = { canteenId: cart.canteenId, items: cart.lines.map((l) => ({ foodItemId: l.foodItemId, quantity: l.quantity })), paymentMethod: pay, notes: notes || undefined, pickupTime: pickup ? new Date(pickup).toISOString() : undefined };
      if (!customer) body.guest = { name, phone };
      const payload = JSON.stringify(body);
      if (!checkoutAttempt.current || checkoutAttempt.current.payload !== payload) {
        checkoutAttempt.current = { payload, key: crypto.randomUUID() };
      }
      const o = await api('/orders', { body, headers: { 'Idempotency-Key': checkoutAttempt.current.key } });
      checkoutAttempt.current = null;
      if (!customer) { const g = JSON.parse(localStorage.getItem('aaac_guest_orders') || '[]'); localStorage.setItem('aaac_guest_orders', JSON.stringify([{ id: o.id, orderNo: o.orderNo, phone }, ...g].slice(0, 10))); }
      cart.clear(); nav(`/orders/${o.id}${customer ? '' : `?phone=${encodeURIComponent(phone)}`}`);
    } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
  };
  return (
    <div className="page"><h1>Checkout</h1>
      <div className="grid g2">
        <form className="card stack" onSubmit={submit}>
          {staffOnly && <div className="notice">You are signed in as staff. Customer orders are placed as a guest; use the Counter screen for walk-in billing.</div>}
          <ErrorBox msg={err} />
          <Field label="Name"><input required value={name} onChange={(e) => setName(e.target.value)} readOnly={customer} /></Field>
          <Field label="Phone number"><input type="tel" required={!customer} value={phone} onChange={(e) => setPhone(e.target.value)} readOnly={customer && !!user?.phone} /></Field>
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
  const { id } = useParams(); const [sp] = useSearchParams(); const phone = sp.get('phone') ?? undefined; const { user } = useAuth(); const toast = useToast();
  const [o, setO] = useState<any>(null); const [err, setErr] = useState('');
  const load = useCallback(() => api(`/orders/${id}`, { query: { phone } }).then(setO).catch((e) => setErr(e.message)), [id, phone]);
  useEffect(() => { load(); const t = setInterval(load, 8000); return () => clearInterval(t); }, [load]);
  useLive(load, !!user, 60000);
  const act = async (fn: () => Promise<any>, msg: string) => { try { await fn(); toast(msg); load(); } catch (e) { toast(errMsg(e), 'err'); } };
  if (err) return <div className="page"><div className="error">{err}</div></div>;
  if (!o) return <div className="page"><Empty>Loading order…</Empty></div>;
  return (
    <div className="page"><div className="row between"><h1 style={{ margin: 0 }}>Order {o.orderNo}</h1><StatusBadge s={o.status} /></div>
      <div className="grid g2" style={{ marginTop: 18 }}>
        <div className="card stack token">
          {o.status !== 'CANCELLED' && o.tokenCode ? <><div className="small muted">Show this token at {o.canteenName}</div><div className="code" aria-label={`Token ${o.tokenCode.split('').join(' ')}`}>{o.tokenCode}</div>{o.qr && <img src={o.qr} alt={`QR code for token ${o.tokenCode}`} />}
            <div className="small muted">{o.tokenStatus === 'COLLECTED' ? 'This token has been used.' : 'One-time token: it stops working once collected.'}</div></> : <div className="muted">No active token.</div>}
        </div>
        <div className="card stack"><h2>Progress</h2><Timeline o={o} /></div>
        <div className="card stack"><h2>Items</h2><div className="small muted">{o.canteenName}{o.pickupTime ? ` · pickup ${new Date(o.pickupTime).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : ''}</div><OrderLines o={o} />
          <div className="row"><span>Payment:</span><StatusBadge s={o.payment?.status} /><span className="small muted">{o.payment?.method}</span></div>
          {o.payment?.isDemo && o.payment.status === 'PAID' && <div className="notice">DEMO payment — not a real transaction.</div>}
          <div className="row">
            {o.payment?.method === 'UPI' && o.payment.status === 'PENDING' && o.status !== 'CANCELLED' && <button className="btn" onClick={() => act(() => api(`/orders/${o.id}/demo-pay`, { body: {}, query: { phone } }), 'Demo payment recorded')}>Pay with UPI (demo)</button>}
            {o.payment?.method === 'CASH' && o.payment.status === 'PENDING' && o.status !== 'CANCELLED' && <span className="notice">Pay cash at the counter to collect.</span>}
            {o.status === 'PLACED' && <button className="btn ghost" onClick={() => confirm('Cancel this order?') && act(() => api(`/orders/${o.id}/cancel`, { body: {}, query: { phone } }), 'Order cancelled')}>Cancel order</button>}
          </div></div>
      </div>
      {!user && <p className="muted small">Bookmark this page, or use <Link to="/track">Track order</Link> with your order number and phone.</p>}
    </div>
  );
}

export function TrackPage() {
  const nav = useNavigate(); const [orderNo, setNo] = useState(''); const [phone, setPhone] = useState(''); const [err, setErr] = useState('');
  const saved: any[] = JSON.parse(localStorage.getItem('aaac_guest_orders') || '[]');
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
  const { user } = useAuth(); const [rows, setRows] = useState<any[] | null>(null);
  const load = useCallback(() => api('/orders/mine').then(setRows).catch(() => setRows([])), []); useEffect(() => { load(); }, [load]); useLive(load, !!user, 30000);
  return <AppShell title="My orders">{!rows ? <Empty>Loading…</Empty> : !rows.length ? <Empty>You have not placed any orders yet. <Link to="/canteens">Order food</Link></Empty> :
    <div className="grid g2">{rows.map((o) => <Link key={o.id} to={`/orders/${o.id}`} className="ordercard" style={{ textDecoration: 'none', color: 'inherit' }}><div className="row between"><b>{o.orderNo}</b><StatusBadge s={o.status} /></div><div className="small muted">{o.canteenName} · {new Date(o.placedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</div>
      <div>{o.items.map((i: any) => `${i.quantity} × ${i.nameSnapshot}`).join(', ')}</div><div className="row between"><b>{rupees(o.total)}</b><StatusBadge s={o.payment?.status} /></div></Link>)}</div>}</AppShell>;
}

export function CustomerHome() {
  const { user } = useAuth(); const cart = useCart(); const toast = useToast(); const [canteens, setCanteens] = useState<any[]>([]); const [sel, setSel] = useState(''); const [menu, setMenu] = useState<any>(null); const [orders, setOrders] = useState<any[]>([]); const [q, setQ] = useState(''); const [notes, setNotes] = useState<any[]>([]);
  useEffect(() => { if (user?.collegeId) api(`/colleges/${user.collegeId}/canteens`).then((c) => { setCanteens(c); setSel(c[0]?.id ?? ''); }); api('/notifications').then(setNotes).catch(() => {}); }, [user]);
  const loadMenu = useCallback(() => { if (sel) api(`/canteens/${sel}/menu`, { query: { search: q } }).then(setMenu); }, [sel, q]);
  useEffect(() => { loadMenu(); }, [loadMenu]);
  useLive(loadMenu, !!sel, 15000);
  const loadOrders = useCallback(() => api('/orders/mine').then(setOrders).catch(() => {}), []); useEffect(() => { loadOrders(); }, [loadOrders]); useLive(loadOrders, true, 30000);
  const active = orders.find((o) => !['COLLECTED', 'CANCELLED'].includes(o.status));
  const dashboardTitle = hasRole(user, 'TEACHER') && !hasRole(user, 'STUDENT') ? 'Faculty Dashboard' : 'Student Dashboard';
  return (
    <AppShell title={dashboardTitle}>
      <div className="stack">
        <div className="card" style={{ background: 'linear-gradient(120deg, var(--surface), var(--white))' }}><p className="script" style={{ fontFamily: 'var(--script)', fontSize: '1.8rem', margin: 0, color: 'var(--navy)' }}>Welcome, {user?.fullName.split(' ')[0]} — Good food, less waiting.</p>
          <h1>Order online. Track it. Collect with your token.</h1><div className="row"><Link to={sel ? `/c/${sel}` : '/canteens'} className="btn red">Order food</Link><Link to="/orders" className="btn ghost">My orders</Link></div></div>
        <div className="search"><input type="search" placeholder="Search food items…" aria-label="Search food" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        {canteens.length > 1 && <div className="cats">{canteens.map((c) => <button key={c.id} className={`cat ${sel === c.id ? 'on' : ''}`} onClick={() => setSel(c.id)}>{c.name}</button>)}</div>}
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
          <div className="card stack" style={{ gridColumn: 'span 2' }}><div className="row between"><h2 style={{ margin: 0 }}>Today’s menu</h2>{sel && <Link to={`/c/${sel}`}>View all</Link>}</div>
            {!menu ? <Empty>Loading…</Empty> : !menu.items.length ? <Empty>Nothing published yet.</Empty> : <div className="foods" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))' }}>{menu.items.slice(0, 8).map((i: any) => (
              <article key={i.id} className="food"><FoodImage name={i.name} src={i.imageUrl} soldOut={!i.available} /><div className="body"><b>{i.name}</b><span className={`badge ${!i.available ? 'bad' : i.availableQty <= 5 ? 'warn' : 'ok'}`} style={{ alignSelf: 'flex-start' }}>{i.available ? `Available – ${i.availableQty} left` : 'Sold Out'}</span><div className="foot"><span className="price">{rupees(i.price)}</span><button className="btn sm" disabled={!i.available} onClick={() => cart.add({ id: menu.canteen.id, name: menu.canteen.name }, { foodItemId: i.id, name: i.name, price: Number(i.price), imageUrl: i.imageUrl }) && toast(`${i.name} added`)}>Add +</button></div></div></article>))}</div>}</div>
          <div className="card soft stack"><h2 style={{ margin: 0 }}>Your order</h2>{active ? <><div className="row between"><b>{active.orderNo}</b><StatusBadge s={active.status} /></div><Timeline o={active} /><Link className="btn" to={`/orders/${active.id}`}>View order details</Link></> : <Empty>No active order.</Empty>}</div>
          <div className="card stack"><h2 style={{ margin: 0 }}>Notices</h2>{!notes.length ? <Empty>No notices.</Empty> : notes.slice(0, 5).map((n) => <div key={n.id} className="line"><span>{n.title}</span><span className="small muted">{new Date(n.createdAt).toLocaleDateString()}</span></div>)}</div>
        </div>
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
