import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, errMsg, rupees, upload, when } from '../api';
import { useAuth, useLive, useToast } from '../state';
import { AppShell } from '../components/Layouts';
import { CanteenPicker, Empty, ErrorBox, Field, FoodImage, OrderLines, Qty, StatusBadge, Tabs, useStaffCanteens } from '../components/ui';

type Tab = 'orders' | 'bill' | 'menu' | 'stock';
export default function Counter() {
  const { user } = useAuth(); const { canteens, canteenId, setCanteenId } = useStaffCanteens(user); const [tab, setTab] = useState<Tab>('orders');
  const perm = user?.canteenPermissions.find((p) => p.canteenId === canteenId); const admin = user?.roles.includes('COLLEGE_ADMIN');
  const can = (k: string) => admin || perm?.[k];
  const tabs: [Tab, string][] = [['orders', 'Orders']]; if (can('canBill')) tabs.push(['bill', 'New bill']); if (can('canManageMenu')) tabs.push(['menu', 'Menu']); if (can('canManageStock')) tabs.push(['stock', 'Stock']);
  return (
    <AppShell title="Food counter">
      <div className="row between"><CanteenPicker canteens={canteens} value={canteenId} onChange={setCanteenId} /></div>
      {!canteenId ? <Empty>No canteen is assigned to your account yet.</Empty> : <>
        <Tabs tabs={tabs} value={tab} onChange={setTab} />
        {tab === 'orders' && <OrdersTab canteenId={canteenId} canBill={!!can('canBill')} canCollect={!!can('canCollect')} />}
        {tab === 'bill' && <BillTab canteenId={canteenId} />}
        {tab === 'menu' && <MenuTab canteenId={canteenId} />}
        {tab === 'stock' && <StockTab canteenId={canteenId} />}
      </>}
    </AppShell>
  );
}

function OrdersTab({ canteenId, canBill, canCollect }: { canteenId: string; canBill: boolean; canCollect: boolean }) {
  const toast = useToast(); const [rows, setRows] = useState<any[] | null>(null); const [search, setSearch] = useState(''); const [show, setShow] = useState('active');
  const load = useCallback(() => api(`/canteens/${canteenId}/orders`, { query: { status: show === 'active' ? 'PLACED,ACCEPTED,PREPARING,READY' : 'COLLECTED,CANCELLED', search: search || undefined, date: show === 'active' ? undefined : undefined } }).then(setRows).catch(() => setRows([])), [canteenId, show, search]);
  useEffect(() => { load(); }, [load]); const live = useLive(load, true, 8000);
  const act = async (fn: () => Promise<any>, m: string) => { try { await fn(); toast(m); load(); } catch (e) { toast(errMsg(e), 'err'); } };
  const NEXT: Record<string, [string, string]> = { PLACED: ['ACCEPTED', 'Accept'], ACCEPTED: ['PREPARING', 'Start preparing'], PREPARING: ['READY', 'Mark ready'] };
  return (
    <div className="stack">
      <div className="row"><Tabs tabs={[['active', 'Active'], ['done', 'Finished today']]} value={show} onChange={setShow} /><input style={{ maxWidth: 260 }} placeholder="Search order no. or name" aria-label="Search orders" value={search} onChange={(e) => setSearch(e.target.value)} /><span className="small muted">{live ? '● Live' : 'Auto-refreshing'}</span></div>
      {!rows ? <Empty>Loading…</Empty> : !rows.length ? <Empty>No orders here.</Empty> : <div className="grid g3">{rows.map((o) => (
        <div className="ordercard" key={o.id}><div className="row between"><b>{o.orderNo}</b><StatusBadge s={o.status} /></div>
          <div className="small muted">{o.guestName ?? 'Customer'} · {when(o.placedAt)} · token <b>{o.tokenCode}</b></div><OrderLines o={o} />
          <div className="row"><StatusBadge s={o.payment?.status} /><span className="small muted">{o.payment?.method}{o.payment?.isDemo ? ' (demo)' : ''}</span></div>
          <div className="row">
            {canBill && o.payment?.status === 'PENDING' && o.status !== 'CANCELLED' && <button className="btn sm" onClick={() => act(() => api(`/orders/${o.id}/payment`, { body: { status: 'PAID' } }), 'Payment recorded')}>Record {o.payment.method === 'CASH' ? 'cash' : 'UPI'} paid</button>}
            {NEXT[o.status] && <button className="btn sm navy" onClick={() => act(() => api(`/orders/${o.id}/status`, { body: { status: NEXT[o.status][0] } }), `${NEXT[o.status][1]} done`)}>{NEXT[o.status][1]}</button>}
            {canBill && ['PLACED', 'ACCEPTED'].includes(o.status) && <button className="btn sm ghost" onClick={() => confirm('Cancel this order and return stock?') && act(() => api(`/orders/${o.id}/cancel`, { body: {} }), 'Order cancelled')}>Cancel</button>}
            {canCollect && o.status === 'READY' && <button className="btn sm red" onClick={() => act(async () => { const r = await api(`/canteens/${canteenId}/collection/confirm`, { body: { token: o.tokenCode } }).catch((e) => { throw new Error(e.body?.result ?? e.message); }); return r; }, 'Collected')}>Confirm collection</button>}
          </div></div>))}</div>}
    </div>
  );
}

function BillTab({ canteenId }: { canteenId: string }) {
  const toast = useToast(); const [menu, setMenu] = useState<any[]>([]); const [cart, setCart] = useState<Record<string, number>>({}); const [pay, setPay] = useState<'CASH' | 'UPI'>('CASH'); const [paid, setPaid] = useState(true); const [name, setName] = useState(''); const [phone, setPhone] = useState(''); const [ref, setRef] = useState(''); const [err, setErr] = useState(''); const [made, setMade] = useState<any>(null);
  const load = useCallback(() => api(`/canteens/${canteenId}/menu`).then((d) => setMenu(d.items)), [canteenId]); useEffect(() => { load(); setCart({}); setMade(null); }, [load]);
  const lines = menu.filter((i) => cart[i.id]); const total = lines.reduce((a, i) => a + Number(i.price) * cart[i.id], 0);
  const submit = async (e: FormEvent) => { e.preventDefault(); setErr(''); try {
    const o = await api(`/canteens/${canteenId}/counter-orders`, { body: { items: lines.map((i) => ({ foodItemId: i.id, quantity: cart[i.id] })), paymentMethod: pay, recordPaid: paid, customerName: name || undefined, customerPhone: phone || undefined, upiReference: pay === 'UPI' && ref ? ref : undefined } });
    setMade(o); setCart({}); load(); toast('Bill created'); } catch (x) { setErr(errMsg(x)); load(); } };
  if (made) return <div className="card stack token" style={{ maxWidth: 420 }}><h2>Bill created</h2><div>{made.orderNo}</div><div className="code">{made.tokenCode}</div>{made.qr && <img src={made.qr} alt="Token QR" />}<OrderLines o={made} /><StatusBadge s={made.payment.status} /><button className="btn" onClick={() => setMade(null)}>New bill</button></div>;
  return (
    <div className="grid g2">
      <div className="card stack"><h2>Select items</h2>{!menu.length ? <Empty>No published items.</Empty> : menu.map((i) => <div className="line" key={i.id}><div><b>{i.name}</b><div className="small muted">{rupees(i.price)} · {i.available ? `${i.availableQty} left` : 'sold out'}</div></div>{cart[i.id] ? <Qty q={cart[i.id]} set={(n) => setCart((c) => ({ ...c, [i.id]: Math.max(0, n) }))} /> : <button className="btn sm" disabled={!i.available} onClick={() => setCart((c) => ({ ...c, [i.id]: 1 }))}>Add</button>}</div>)}</div>
      <form className="card stack" onSubmit={submit}><h2>Bill</h2><ErrorBox msg={err} />
        {lines.map((i) => <div className="line" key={i.id}><span>{cart[i.id]} × {i.name}</span><span>{rupees(Number(i.price) * cart[i.id])}</span></div>)}<div className="line"><b>Total</b><b>{rupees(total)}</b></div>
        <Field label="Payment method"><select value={pay} onChange={(e) => setPay(e.target.value as any)}><option value="CASH">Cash</option><option value="UPI">UPI (confirmed by cashier)</option></select></Field>
        {pay === 'UPI' && <Field label="UPI reference (from the payment app)"><input value={ref} onChange={(e) => setRef(e.target.value)} /></Field>}
        <label className="row"><input type="checkbox" checked={paid} onChange={(e) => setPaid(e.target.checked)} /> {pay === 'CASH' ? 'Cash received' : 'Payment received'}</label>
        <Field label="Customer name (optional)"><input value={name} onChange={(e) => setName(e.target.value)} /></Field><Field label="Phone (optional)"><input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <button className="btn red" disabled={!lines.length}>Create bill & token</button></form>
    </div>
  );
}

function MenuTab({ canteenId }: { canteenId: string }) {
  const { user } = useAuth(); const toast = useToast(); const [items, setItems] = useState<any[]>([]); const [cats, setCats] = useState<any[]>([]); const [edit, setEdit] = useState<any>(null); const [adding, setAdding] = useState(false);
  const load = useCallback(() => { api(`/canteens/${canteenId}/food`).then(setItems); if (user?.collegeId) api(`/colleges/${user.collegeId}/categories`).then(setCats); }, [canteenId, user]); useEffect(() => { load(); }, [load]);
  const act = async (fn: () => Promise<any>, m: string) => { try { await fn(); toast(m); load(); } catch (e) { toast(errMsg(e), 'err'); } };
  return (
    <div className="stack">
      <div className="row between"><h2 style={{ margin: 0 }}>Menu items</h2><button className="btn" onClick={() => { setAdding(true); setEdit(null); }}>Add food item</button></div>
      {(adding || edit) && <FoodForm canteenId={canteenId} cats={cats} item={edit} onDone={() => { setAdding(false); setEdit(null); load(); }} />}
      <div className="grid g3">{items.map((i) => (
        <div className="food" key={i.id}><FoodImage name={i.name} src={i.imageUrl} veg={i.isVeg} soldOut={i.isSoldOut} />
          <div className="body"><div className="row between"><h3>{i.name}</h3><span className="price">{rupees(i.price)}</span></div>
            <div className="row"><span className={`badge ${i.isPublished ? 'ok' : ''}`}>{i.isPublished ? 'Published' : 'Hidden'}</span><span className={`badge ${i.availableQty <= i.lowStockThreshold ? 'warn' : ''}`}>{i.availableQty} in stock</span></div>
            <div className="row">
              <button className="btn sm" onClick={() => act(() => api(`/food/${i.id}/${i.isPublished ? 'unpublish' : 'publish'}`, { body: {} }), i.isPublished ? 'Unpublished' : 'Published')}>{i.isPublished ? 'Unpublish' : 'Publish'}</button>
              <button className="btn sm ghost" onClick={() => act(() => api(`/food/${i.id}/sold-out`, { body: { soldOut: !i.isSoldOut } }), i.isSoldOut ? 'Back on sale' : 'Marked sold out')}>{i.isSoldOut ? 'Mark available' : 'Mark sold out'}</button>
              <button className="btn sm ghost" onClick={() => { setEdit(i); setAdding(false); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>Edit</button></div></div></div>))}</div>
    </div>
  );
}
function FoodForm({ canteenId, cats, item, onDone }: { canteenId: string; cats: any[]; item?: any; onDone: () => void }) {
  const toast = useToast(); const [f, setF] = useState({ name: item?.name ?? '', description: item?.description ?? '', categoryId: item?.categoryId ?? '', price: item?.price ?? '', initialQty: '0', isVeg: item?.isVeg ?? true, imageUrl: item?.imageUrl ?? '' }); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const pick = async (file?: File) => { if (!file) return; try { setF({ ...f, imageUrl: await upload(canteenId, file) }); } catch (e) { setErr(errMsg(e)); } };
  const submit = async (e: FormEvent) => { e.preventDefault(); setBusy(true); setErr(''); try {
    const body: any = { name: f.name, description: f.description || undefined, categoryId: f.categoryId || null, price: Number(f.price), isVeg: f.isVeg, imageUrl: f.imageUrl || null };
    if (item) await api(`/food/${item.id}`, { method: 'PUT', body }); else await api(`/canteens/${canteenId}/food`, { body: { ...body, initialQty: Number(f.initialQty) } });
    toast(item ? 'Item saved' : 'Item added — publish it to show customers'); onDone(); } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); } };
  return (
    <form className="card stack" onSubmit={submit}><h2>{item ? `Edit ${item.name}` : 'Add food item'}</h2><ErrorBox msg={err} />
      <div className="form-grid"><Field label="Food name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Category"><select value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}><option value="">None</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Price (₹)"><input type="number" required min="1" step="0.5" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>
        {!item && <Field label="Available quantity today"><input type="number" min="0" value={f.initialQty} onChange={(e) => setF({ ...f, initialQty: e.target.value })} /></Field>}
        <Field label="Photo (JPG, PNG or WebP, up to 5 MB)"><input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => pick(e.target.files?.[0])} /></Field></div>
      <Field label="Description"><textarea maxLength={300} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <label className="row"><input type="checkbox" checked={f.isVeg} onChange={(e) => setF({ ...f, isVeg: e.target.checked })} /> Vegetarian</label>
      {f.imageUrl && <div style={{ maxWidth: 200 }}><FoodImage name={f.name || '?'} src={f.imageUrl} /></div>}
      <div className="row"><button className="btn" disabled={busy}>{item ? 'Save changes' : 'Add item'}</button><button type="button" className="btn ghost" onClick={onDone}>Cancel</button></div></form>
  );
}

function StockTab({ canteenId }: { canteenId: string }) {
  const toast = useToast(); const [dash, setDash] = useState<any>(null); const [hist, setHist] = useState<any[]>([]); const [kind, setKind] = useState<'food' | 'ing'>('food');
  const blank = { itemId: '', stockDate: new Date().toLocaleDateString('en-CA'), received: '0', used: '0', wastage: '0', minThreshold: '', remarks: '' }; const [f, setF] = useState(blank); const [err, setErr] = useState(''); const [ing, setIng] = useState('');
  const load = useCallback(() => { api(`/canteens/${canteenId}/stock/dashboard`).then(setDash); api(`/canteens/${canteenId}/stock/history`).then(setHist); }, [canteenId]); useEffect(() => { load(); }, [load]);
  const list: any[] = dash ? (kind === 'food' ? dash.food : dash.ingredients) : []; const cur = list.find((x) => x.id === f.itemId); const opening = cur?.available ?? 0;
  const closing = opening + Number(f.received) - Number(f.used) - Number(f.wastage);
  const submit = async (e: FormEvent) => { e.preventDefault(); setErr(''); try {
    await api(`/canteens/${canteenId}/stock`, { body: { [kind === 'food' ? 'foodItemId' : 'ingredientId']: f.itemId, stockDate: f.stockDate, received: Number(f.received), used: Number(f.used), wastage: Number(f.wastage), minThreshold: f.minThreshold ? Number(f.minThreshold) : undefined, remarks: f.remarks || undefined } });
    toast('Stock entry saved'); setF({ ...blank, stockDate: f.stockDate }); load(); } catch (x) { setErr(errMsg(x)); } };
  const addIng = async () => { if (!ing.trim()) return; try { await api(`/canteens/${canteenId}/ingredients`, { body: { name: ing.trim() } }); setIng(''); toast('Ingredient added'); load(); } catch (x) { toast(errMsg(x), 'err'); } };
  return (
    <div className="stack">
      {dash && dash.lowStock.length > 0 && <div className="notice"><b>Needs attention:</b> {dash.lowStock.map((x: any) => `${x.name} (${x.state === 'OUT' ? 'out of stock' : `low: ${x.available}`})`).join(', ')}</div>}
      <div className="grid g2">
        <form className="card stack" onSubmit={submit}><h2>Daily stock entry</h2><ErrorBox msg={err} />
          <Tabs tabs={[['food', 'Food item'], ['ing', 'Ingredient']]} value={kind} onChange={(k) => { setKind(k); setF({ ...f, itemId: '' }); }} />
          <Field label={kind === 'food' ? 'Food item' : 'Ingredient'}><select required value={f.itemId} onChange={(e) => setF({ ...f, itemId: e.target.value })}><option value="">Select</option>{list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
          <div className="form-grid"><Field label="Stock date"><input type="date" value={f.stockDate} onChange={(e) => setF({ ...f, stockDate: e.target.value })} /></Field>
            <Field label="Opening stock (current)"><input readOnly value={f.itemId ? opening : ''} /></Field>
            <Field label="New stock received"><input type="number" min="0" step={kind === 'food' ? 1 : 0.001} value={f.received} onChange={(e) => setF({ ...f, received: e.target.value })} /></Field>
            <Field label="Quantity used / sold"><input type="number" min="0" step={kind === 'food' ? 1 : 0.001} value={f.used} onChange={(e) => setF({ ...f, used: e.target.value })} /></Field>
            <Field label="Wastage"><input type="number" min="0" step={kind === 'food' ? 1 : 0.001} value={f.wastage} onChange={(e) => setF({ ...f, wastage: e.target.value })} /></Field>
            <Field label="Closing stock (calculated)"><input readOnly value={f.itemId ? (Math.round(closing * 1000) / 1000) : ''} style={closing < 0 ? { color: 'var(--accent)' } : undefined} /></Field>
            <Field label="Minimum stock threshold"><input type="number" min="0" placeholder={cur ? String(cur.threshold) : ''} value={f.minThreshold} onChange={(e) => setF({ ...f, minThreshold: e.target.value })} /></Field></div>
          <Field label="Remarks"><input maxLength={200} value={f.remarks} onChange={(e) => setF({ ...f, remarks: e.target.value })} /></Field>
          <button className="btn" disabled={!f.itemId || closing < 0}>Save stock entry</button><p className="small muted">Entries are never overwritten; corrections are saved as new entries.</p></form>
        <div className="card stack"><h2>Add ingredient</h2><div className="row"><input aria-label="Ingredient name" placeholder="e.g. Rice" value={ing} onChange={(e) => setIng(e.target.value)} style={{ flex: 1 }} /><button className="btn" onClick={addIng}>Add</button></div></div>
      </div>
      <div className="card stack"><h2>Inventory today</h2><div className="table-wrap"><table><thead><tr><th>Item</th><th>Opening</th><th>Received</th><th>Used</th><th>Wastage</th><th>Available</th><th>Status</th></tr></thead><tbody>
        {dash && [...dash.food, ...dash.ingredients].map((x: any) => <tr key={x.id}><td>{x.name}</td><td>{x.today?.opening ?? '–'}</td><td>{x.today?.received ?? '–'}</td><td>{x.today?.used ?? '–'}</td><td>{x.today?.wastage ?? '–'}</td><td><b>{x.available}</b></td><td><span className={`badge ${x.state === 'OK' ? 'ok' : x.state === 'LOW' ? 'warn' : 'bad'}`}>{x.state === 'OK' ? 'In stock' : x.state === 'LOW' ? 'Low' : 'Out'}</span></td></tr>)}</tbody></table></div></div>
      <div className="card stack"><h2>Stock history</h2><div className="table-wrap"><table><thead><tr><th>Date</th><th>Item</th><th>Open</th><th>+In</th><th>Used</th><th>Waste</th><th>Close</th><th>By</th><th>Remarks</th></tr></thead><tbody>
        {hist.map((h) => <tr key={h.e.id}><td>{h.e.stockDate}</td><td>{h.foodName ?? h.ingredientName}</td><td>{+h.e.openingStock}</td><td>{+h.e.received}</td><td>{+h.e.used}</td><td>{+h.e.wastage}</td><td><b>{+h.e.closingStock}</b></td><td>{h.enteredBy}</td><td>{h.e.remarks}</td></tr>)}</tbody></table></div></div>
    </div>
  );
}
