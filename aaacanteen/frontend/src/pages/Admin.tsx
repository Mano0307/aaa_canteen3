 import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, errMsg, rupees } from '../api';
import { useAuth, useToast, applyTheme, roleLabel } from '../state';
import { AppShell } from '../components/Layouts';
import { CollegeBranding } from '../components/CollegeBranding';
import { Empty, ErrorBox, Field, StatusBadge } from '../components/ui';
import {
  InventoryDashboard,
  ProfitManagementPage,
  PurchaseModule,
  ReportsHubPage,
  StockManagementPage,
  SupplierManagementPage,
} from './AdminInventoryModule';

type Tab = 'overview' | 'approvals' | 'users' | 'canteens' | 'inventory' | 'snack-purchase' | 'ingredient-purchase' | 'suppliers' | 'stock-mgmt' | 'profit' | 'reports' | 'orders' | 'theme';

export default function Admin() {
  const [sp, setSp] = useSearchParams();
  const tab = (sp.get('tab') as Tab) || 'overview';
  const setTab = (t: Tab) => setSp({ tab: t });
  return (
    <AppShell title="College admin">
      {tab === 'overview' && <Overview go={setTab} />}
      {tab === 'approvals' && <Approvals />}
      {tab === 'users' && <Users />}
      {tab === 'canteens' && <Canteens />}
      {tab === 'inventory' && <InventoryDashboard />}
      {tab === 'snack-purchase' && <PurchaseModule kind="snack" />}
      {tab === 'ingredient-purchase' && <PurchaseModule kind="ingredient" />}
      {tab === 'suppliers' && <SupplierManagementPage />}
      {tab === 'stock-mgmt' && <StockManagementPage />}
      {tab === 'profit' && <ProfitManagementPage />}
      {tab === 'reports' && <ReportsHubPage />}
      {tab === 'orders' && <Orders />}
      {tab === 'theme' && <ThemeTab />}
    </AppShell>
  );
}

function Overview({ go }: { go: (t: Tab) => void }) {
  const [d, setD] = useState<any>(null);
  useEffect(() => { api('/admin/overview').then(setD); }, []);
  if (!d) return <Empty>Loading…</Empty>;
  return (
    <div className="stack">
      <div className="grid g4">
        <div className="card stat"><b>{d.ordersToday}</b>Orders today</div>
        <div className="card stat"><b>{rupees(d.salesToday)}</b>Sales today</div>
        <button className="card stat" style={{ border: 0, font: 'inherit', textAlign: 'left', cursor: 'pointer' }} onClick={() => go('approvals')}>
          <b>{d.pendingApprovals}</b>Pending approvals
        </button>
        <div className="card stat"><b>{d.lowStock.length}</b>Low-stock items</div>
      </div>
      <div className="card stack">
        <h2>Low-stock alerts</h2>
        {!d.lowStock.length ? <Empty>All published items are above their threshold.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Item</th><th>Canteen</th><th>Left</th><th>Threshold</th></tr></thead>
            <tbody>{d.lowStock.map((x: any) => (
              <tr key={x.id}>
                <td>{x.name}</td><td>{x.canteen}</td>
                <td><span className={`badge ${x.qty === 0 ? 'bad' : 'warn'}`}>{x.qty}</span></td>
                <td>{x.threshold}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </div>
  );
}

function Approvals() {
  const toast = useToast();
  const [rows, setRows] = useState<any[] | null>(null);
  const [canteens, setCanteens] = useState<any[]>([]);
  const [pick, setPick] = useState<Record<string, { role: string; canteenId: string }>>({});
  const load = useCallback(() => api('/admin/users', { query: { status: 'PENDING' } }).then(setRows), []);
  useEffect(() => { load(); api('/admin/canteens').then(setCanteens); }, [load]);
  const act = async (fn: () => Promise<any>, m: string) => {
    try { await fn(); toast(m); load(); } catch (e) { toast(errMsg(e), 'err'); }
  };
  return (
    <div className="card stack">
      <h2>Staff approvals</h2>
      <p className="small muted">Only staff accounts need approval. Choose the role and canteen, then approve.</p>
      {!rows ? <Empty>Loading…</Empty> : !rows.length ? <Empty>No accounts are waiting for approval.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Canteen</th><th>Actions</th></tr></thead>
          <tbody>{rows.map((u) => {
            const p = pick[u.id] ?? { role: 'FOOD_COUNTER', canteenId: canteens[0]?.id ?? '' };
            const isStaff = ['FOOD_COUNTER', 'KITCHEN', 'COLLECTION'].includes(p.role);
            return (
              <tr key={u.id}>
                <td><b>{u.fullName}</b></td>
                <td className="small">{u.email}</td>
                <td>
                  <select value={p.role} onChange={(e) => setPick({ ...pick, [u.id]: { ...p, role: e.target.value } })}>
                    <option value="FOOD_COUNTER">Food counter / cashier</option>
                    <option value="KITCHEN">Kitchen</option>
                    <option value="COLLECTION">Collection</option>
                    <option value="TEACHER">Faculty</option>
                    <option value="STUDENT">Student</option>
                  </select>
                </td>
                <td>
                  {isStaff ? (
                    <select value={p.canteenId} onChange={(e) => setPick({ ...pick, [u.id]: { ...p, canteenId: e.target.value } })}>
                      {canteens.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  ) : <span className="small muted">–</span>}
                </td>
                <td>
                  <div className="row">
                    <button className="btn sm" onClick={() => act(() => api(`/admin/users/${u.id}/approve`, {
                      body: isStaff ? { roles: [p.role], canteenId: p.canteenId } : { roles: [p.role] },
                    }), `${u.fullName} approved`)}>Approve</button>
                    <button className="btn sm ghost" onClick={() => act(() => api(`/admin/users/${u.id}/reject`, { body: {} }), 'Rejected')}>Reject</button>
                  </div>
                </td>
              </tr>
            );
          })}</tbody>
        </table></div>
      )}
    </div>
  );
}

const STAFF_ROLES: [string, string][] = [
  ['FOOD_COUNTER', 'Food counter / cashier'], ['CANTEEN_OPERATIONS', 'Operations'],
  ['KITCHEN', 'Kitchen'], ['COLLECTION', 'Collection'],
];
const PERMS: [string, string][] = [
  ['canBill', 'Bill'], ['canManageMenu', 'Menu'], ['canManageStock', 'Stock'],
  ['canKitchen', 'Kitchen'], ['canCollect', 'Collect'],
];

function Users() {
  const toast = useToast();
  const [rows, setRows] = useState<any[] | null>(null);
  const [status, setStatus] = useState('');
  const [canteens, setCanteens] = useState<any[]>([]);
  const [edit, setEdit] = useState<any>(null);
  const [perm, setPerm] = useState<any>({});
  const [cid, setCid] = useState('');
  const [adding, setAdding] = useState(false);
  const [addErr, setAddErr] = useState('');
  const [sf, setSf] = useState({ fullName: '', email: '', phone: '', password: '', role: 'FOOD_COUNTER', canteenId: '' });

  const load = useCallback(() => api('/admin/users', { query: { status: status || undefined } }).then(setRows), [status]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    api('/admin/canteens').then((cs) => {
      setCanteens(cs);
      setSf((p) => ({ ...p, canteenId: p.canteenId || cs[0]?.id || '' }));
    });
  }, []);

  const act = async (fn: () => Promise<any>, m: string) => {
    try { await fn(); toast(m); load(); } catch (e) { toast(errMsg(e), 'err'); }
  };
  const isOp = ['FOOD_COUNTER', 'CANTEEN_OPERATIONS'].includes(sf.role);

  const createStaff = async (e: FormEvent) => {
    e.preventDefault();
    setAddErr('');
    try {
      await api('/admin/users', { body: { ...sf, phone: sf.phone || undefined, canteenId: isOp ? sf.canteenId : undefined } });
      toast('Staff account created');
      setAdding(false);
      setSf({ fullName: '', email: '', phone: '', password: '', role: 'FOOD_COUNTER', canteenId: canteens[0]?.id ?? '' });
      load();
    } catch (x) { setAddErr(errMsg(x)); }
  };

  return (
    <div className="card stack">
      <div className="row between">
        <h2 style={{ margin: 0 }}>Students, faculty and staff</h2>
        <div className="row">
          <button className="btn sm" onClick={() => setAdding((v) => !v)}>{adding ? 'Close' : '+ Add staff'}</button>
          <select style={{ width: 'auto' }} aria-label="Status filter" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {['ACTIVE', 'PENDING', 'DEACTIVATED', 'REJECTED'].map((s) => <option key={s}>{s}</option>)}
          </select>
        </div>
      </div>

      {adding && (
        <form className="card soft stack" onSubmit={createStaff}>
          <h3>Create staff or faculty account</h3>
          <ErrorBox msg={addErr} />
          <div className="form-grid">
            <Field label="Role">
              <select value={sf.role} onChange={(e) => setSf({ ...sf, role: e.target.value })}>
                {STAFF_ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </Field>
            <Field label="Full name"><input required value={sf.fullName} onChange={(e) => setSf({ ...sf, fullName: e.target.value })} /></Field>
            <Field label="Email"><input type="email" required value={sf.email} onChange={(e) => setSf({ ...sf, email: e.target.value })} /></Field>
            <Field label="Phone"><input value={sf.phone} onChange={(e) => setSf({ ...sf, phone: e.target.value })} /></Field>
            {isOp && (
              <Field label="Assigned canteen">
                <select required value={sf.canteenId} onChange={(e) => setSf({ ...sf, canteenId: e.target.value })}>
                  {canteens.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </Field>
            )}
            <Field label="Initial password"><input type="password" required minLength={8} value={sf.password} onChange={(e) => setSf({ ...sf, password: e.target.value })} /></Field>
          </div>
          <div className="row">
            <button className="btn sm">Create account</button>
            <button type="button" className="btn sm ghost" onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </form>
      )}

      {edit && (
        <div className="card soft stack">
          <h3>Permissions for {edit.fullName}</h3>
          <Field label="Canteen">
            <select value={cid} onChange={(e) => setCid(e.target.value)}>
              {canteens.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <div className="row">
            {PERMS.map(([k, l]) => (
              <label key={k} className="row">
                <input type="checkbox" checked={!!perm[k]} onChange={(e) => setPerm({ ...perm, [k]: e.target.checked })} />{l}
              </label>
            ))}
          </div>
          <div className="row">
            <button className="btn sm" onClick={() => act(async () => {
              await api(`/admin/users/${edit.id}/permissions`, {
                method: 'PUT',
                body: {
                  canteenId: cid,
                  permissions: {
                    canBill: !!perm.canBill, canManageMenu: !!perm.canManageMenu, canManageStock: !!perm.canManageStock,
                    canCollect: !!perm.canCollect, canKitchen: !!perm.canKitchen,
                  },
                },
              });
              setEdit(null);
            }, 'Permissions saved')}>Save permissions</button>
            <button className="btn sm ghost" onClick={() => setEdit(null)}>Cancel</button>
          </div>
        </div>
      )}

      {!rows ? <Empty>Loading…</Empty> : (
        <div className="table-wrap cardrows"><table>
          <thead><tr><th>Name</th><th>Roles</th><th>Status</th><th className="hide-sm">Email</th><th>Actions</th></tr></thead>
          <tbody>{rows.map((u) => (
            <tr key={u.id}>
              <td><b>{u.fullName}</b><div className="small muted">{u.registerNo ?? u.employeeId}</div></td>
              <td data-label="Roles">{u.roles.map((r: string) => roleLabel(r)).join(', ') || '–'}</td>
              <td data-label="Status">
                <span className={`badge ${u.status === 'ACTIVE' ? 'ok' : u.status === 'PENDING' ? 'warn' : 'bad'}`}>{u.status.toLowerCase()}</span>
              </td>
              <td className="small hide-sm" data-label="Email">{u.email}</td>
              <td data-label="Actions">
                <div className="row">
                  {u.status === 'ACTIVE' ? (
                    <button className="btn sm ghost" onClick={() => confirm(`Deactivate ${u.fullName}?`) && act(() => api(`/admin/users/${u.id}/deactivate`, { body: {} }), 'Deactivated')}>Deactivate</button>
                  ) : u.status === 'DEACTIVATED' ? (
                    <button className="btn sm" onClick={() => act(() => api(`/admin/users/${u.id}/activate`, { body: {} }), 'Activated')}>Activate</button>
                  ) : null}
                  {u.roles.some((r: string) => ['FOOD_COUNTER', 'CANTEEN_OPERATIONS', 'KITCHEN', 'COLLECTION'].includes(r)) && (
                    <button className="btn sm ghost" onClick={() => { setEdit(u); setCid(u.assignedCanteenId ?? canteens[0]?.id ?? ''); setPerm({}); }}>Permissions</button>
                  )}
                </div>
              </td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </div>
  );
}

function Canteens() {
  const toast = useToast();
  const [rows, setRows] = useState<any[]>([]);
  const [f, setF] = useState({ name: '', location: '' });
  const [err, setErr] = useState('');
  const load = () => api('/admin/canteens').then(setRows);
  useEffect(() => { load(); }, []);
  const add = async (e: FormEvent) => {
    e.preventDefault(); setErr('');
    try { await api('/admin/canteens', { body: f }); setF({ name: '', location: '' }); toast('Canteen added'); load(); }
    catch (x) { setErr(errMsg(x)); }
  };
  const patch = async (id: string, body: any, m: string) => {
    try { await api(`/admin/canteens/${id}`, { method: 'PUT', body }); toast(m); load(); }
    catch (x) { toast(errMsg(x), 'err'); }
  };
  return (
    <div className="grid g2">
      <div className="card stack">
        <h2>Canteens</h2>
        {rows.map((c) => (
          <div key={c.id} className="line">
            <div><b>{c.name}</b><div className="small muted">{c.location}</div></div>
            <div className="row">
              <span className={`badge ${c.isActive ? 'ok' : 'bad'}`}>{c.isActive ? 'Active' : 'Inactive'}</span>
              <button className="btn sm ghost" onClick={() => patch(c.id, { isActive: !c.isActive }, c.isActive ? 'Deactivated' : 'Activated')}>
                {c.isActive ? 'Deactivate' : 'Activate'}
              </button>
              <button className="btn sm ghost" onClick={() => patch(c.id, { isOpen: !c.isOpen }, c.isOpen ? 'Marked closed' : 'Marked open')}>
                {c.isOpen ? 'Close' : 'Open'}
              </button>
              <button className="btn sm ghost" onClick={() => { const name = prompt('Canteen name', c.name); if (name) patch(c.id, { name }, 'Renamed'); }}>Rename</button>
            </div>
          </div>
        ))}
      </div>
      <form className="card stack" onSubmit={add}>
        <h2>Add a canteen</h2>
        <ErrorBox msg={err} />
        <Field label="Name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Location"><input value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></Field>
        <button className="btn">Add canteen</button>
      </form>
    </div>
  );
}

function Orders() {
  const [orders, setOrders] = useState<any[]>([]);
  const [sales, setSales] = useState<any[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  useEffect(() => {
    api('/admin/orders', { query: { from, to } }).then(setOrders);
    api('/admin/reports/sales', { query: { from, to } }).then(setSales);
  }, [from, to]);
  return (
    <div className="stack">
      <div className="row">
        <Field label="From"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      <div className="card stack">
        <h2>Sales by day</h2>
        {!sales.length ? <Empty>No sales in this period.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Date</th><th>Canteen</th><th>Orders</th><th>Sales</th></tr></thead>
            <tbody>{sales.map((s, i) => (
              <tr key={i}><td>{String(s.date).slice(0, 10)}</td><td>{s.canteen}</td><td>{s.orders}</td><td>{rupees(s.sales)}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      <div className="card stack">
        <h2>Orders</h2>
        <div className="table-wrap"><table>
          <thead><tr><th>Order</th><th>Canteen</th><th>Status</th><th>Total</th><th>Placed</th></tr></thead>
          <tbody>{orders.map(({ o, canteen }) => (
            <tr key={o.id}>
              <td>{o.orderNo}</td><td>{canteen}</td><td><StatusBadge s={o.status} /></td>
              <td>{rupees(o.total)}</td><td className="small">{new Date(o.placedAt).toLocaleString()}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </div>
    </div>
  );
}

function ThemeTab() {
  const { user, refresh } = useAuth();
  const toast = useToast();
  const [t, setT] = useState<any>(user?.theme ?? {});
  const keys: [string, string][] = [
    ['primary', 'Primary (buttons, headings)'], ['navy', 'Navy (sidebar, footer)'], ['background', 'Page background'],
    ['surface', 'Soft surface'], ['accent', 'Accent (Order now)'], ['gold', 'Gold (prices)'], ['text', 'Text'],
  ];
  const set = (k: string, v: string) => { const n = { ...t, [k]: v }; setT(n); applyTheme(n); };
  return (
    <div className="card stack" style={{ maxWidth: 560 }}>
      <h2>College theme</h2>
      <p className="muted small">Changes preview instantly; save to apply for everyone in your college.</p>
      <div className="form-grid">
        {keys.map(([k, l]) => (
          <Field key={k} label={l}>
            <input type="color" value={t[k] ?? '#000000'} onChange={(e) => set(k, e.target.value)} style={{ padding: 4, height: 44 }} />
          </Field>
        ))}
      </div>
      <button className="btn" onClick={async () => {
        try {
          const { id, collegeId, ...body } = t;
          await api('/admin/theme', { method: 'PUT', body });
          await refresh();
          toast('Theme saved');
        } catch (e) { toast(errMsg(e), 'err'); }
      }}>Save theme</button>
    </div>
  );
}

export function Super() {
  const toast = useToast();
  const [rows, setRows] = useState<any[]>([]);
  const [ov, setOv] = useState<any>(null);
  const [err, setErr] = useState('');
  const [f, setF] = useState({ name: '', code: '', emailDomain: '', address: '', adminName: '', adminEmail: '', adminPassword: '', primary: '#263AA8' });
  const load = () => { api('/super/colleges').then(setRows); api('/super/overview').then(setOv); };
  useEffect(() => { load(); }, []);
  const add = async (e: FormEvent) => {
    e.preventDefault(); setErr('');
    try {
      await api('/super/colleges', {
        body: {
          name: f.name, code: f.code, emailDomain: f.emailDomain || undefined, address: f.address || undefined,
          theme: { primary: f.primary },
          admin: { fullName: f.adminName, email: f.adminEmail, password: f.adminPassword },
        },
      });
      toast('College created');
      setF({ ...f, name: '', code: '', emailDomain: '', address: '', adminName: '', adminEmail: '', adminPassword: '' });
      load();
    } catch (x) { setErr(errMsg(x)); }
  };
  return (
    <AppShell title="Platform">
      <div className="stack">
        {ov && <div className="grid g4">{Object.entries(ov).map(([k, v]) => <div key={k} className="card stat"><b>{String(v)}</b>{k}</div>)}</div>}
        <div className="grid g2">
          <div className="card stack">
            <h2>Colleges</h2>
            {rows.map((c) => (
              <div className="line" key={c.id}>
                <CollegeBranding college={c} size="sm" showAddress subtitle={`${c.code}${c.emailDomain ? ` · @${c.emailDomain}` : ''}`} />
                <div className="row">
                  <span className={`badge ${c.isActive ? 'ok' : 'bad'}`}>{c.isActive ? 'Active' : 'Inactive'}</span>
                  <button className="btn sm ghost" onClick={async () => {
                    try { await api(`/super/colleges/${c.id}`, { method: 'PUT', body: { isActive: !c.isActive } }); load(); }
                    catch (x) { toast(errMsg(x), 'err'); }
                  }}>{c.isActive ? 'Deactivate' : 'Activate'}</button>
                </div>
              </div>
            ))}
          </div>
          <form className="card stack" onSubmit={add}>
            <h2>Add a college</h2>
            <ErrorBox msg={err} />
            <Field label="College name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <Field label="Address"><input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
            <div className="form-grid">
              <Field label="Short code"><input required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
              <Field label="Email domain (e.g. xyz.edu)"><input value={f.emailDomain} onChange={(e) => setF({ ...f, emailDomain: e.target.value })} /></Field>
            </div>
            <Field label="Primary colour">
              <input type="color" value={f.primary} onChange={(e) => setF({ ...f, primary: e.target.value })} style={{ padding: 4, height: 44 }} />
            </Field>
            <h3>First college admin</h3>
            <Field label="Full name"><input required value={f.adminName} onChange={(e) => setF({ ...f, adminName: e.target.value })} /></Field>
            <Field label="Email"><input type="email" required value={f.adminEmail} onChange={(e) => setF({ ...f, adminEmail: e.target.value })} /></Field>
            <Field label="Temporary password"><input type="password" required minLength={8} value={f.adminPassword} onChange={(e) => setF({ ...f, adminPassword: e.target.value })} /></Field>
            <button className="btn">Create college</button>
          </form>
        </div>
      </div>
    </AppShell>
  );
}