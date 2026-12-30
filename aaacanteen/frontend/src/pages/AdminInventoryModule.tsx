import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, rupees } from '../api';
import { Empty, Field } from '../components/ui';
import { AAACETLogo } from '../components/CollegeBranding';

export function InventoryDashboard() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [canteens, setCanteens] = useState<any[]>([]);
  const [canteenFilter, setCanteenFilter] = useState('');
  const [showAddStock, setShowAddStock] = useState(false);
  const [stockForm, setStockForm] = useState({
    foodItemId: '',
    canteenId: '',
    qty: '',
    unit: 'pcs',
    unitCost: '',
    supplier: '',
    date: new Date().toISOString().slice(0, 10),
    notes: '',
  });
  const [notice, setNotice] = useState('');

  useEffect(() => {
    api('/admin/inventory').then(setRows).catch(() => setRows([]));
    api('/admin/canteens').then(setCanteens).catch(() => {});
  }, []);

  const filtered = useMemo(() => {
    if (!rows) return [];
    if (!canteenFilter) return rows;
    return rows.filter((r) => r.canteen === canteenFilter);
  }, [rows, canteenFilter]);

  const totalItems = filtered.length;
  const totalStock = filtered.reduce((a, r) => a + Number(r.qty ?? 0), 0);
  const lowStockItems = filtered.filter((r) => Number(r.qty) > 0 && Number(r.qty) <= Number(r.threshold ?? 5));
  const outOfStockItems = filtered.filter((r) => Number(r.qty) <= 0 || r.soldOut);

  const calcTotalCost = (Number(stockForm.qty) || 0) * (Number(stockForm.unitCost) || 0);

  const handleAddStock = (e: FormEvent) => {
    e.preventDefault();
    setNotice(
      `Preview calculated: ${stockForm.qty} ${stockForm.unit} × ${rupees(Number(stockForm.unitCost) || 0)} = ${rupees(calcTotalCost)}. Connect POST /api/admin/stock/receive to persist.`,
    );
  };

  return (
    <div className="stack">
      <div className="row between">
        <Field label="Filter by Canteen">
          <select value={canteenFilter} onChange={(e) => setCanteenFilter(e.target.value)} style={{ width: 'auto', minWidth: 220 }}>
            <option value="">All Canteens</option>
            {canteens.map((c) => (
              <option key={c.id} value={c.name}>{c.name}</option>
            ))}
          </select>
        </Field>
        <button type="button" className="btn sm" onClick={() => setShowAddStock((s) => !s)}>
          {showAddStock ? 'Close Add Stock' : '+ Add Stock'}
        </button>
      </div>

      <div className="grid g4">
        <div className="card stat"><b>{totalItems}</b>Total Food Items</div>
        <div className="card stat"><b>{totalStock}</b>Total Available Stock</div>
        <div className="card stat"><b>{lowStockItems.length}</b>Low Stock Items</div>
        <div className="card stat"><b>{outOfStockItems.length}</b>Out of Stock Items</div>
      </div>

      {showAddStock && (
        <form className="card soft stack" onSubmit={handleAddStock}>
          <h3 style={{ margin: 0 }}>Add Stock (Receive)</h3>
          {notice && <div className="notice">{notice}</div>}
          <div className="form-grid">
            <Field label="Food Item">
              <select required value={stockForm.foodItemId} onChange={(e) => setStockForm({ ...stockForm, foodItemId: e.target.value })}>
                <option value="">Select food item</option>
                {(rows ?? []).map((r) => (
                  <option key={r.id} value={r.id}>{r.name} ({r.canteen})</option>
                ))}
              </select>
            </Field>
            <Field label="Quantity to Receive">
              <input type="number" min="1" required value={stockForm.qty} onChange={(e) => setStockForm({ ...stockForm, qty: e.target.value })} />
            </Field>
            <Field label="Unit">
              <input required value={stockForm.unit} onChange={(e) => setStockForm({ ...stockForm, unit: e.target.value })} />
            </Field>
            <Field label="Purchase Cost per Unit (₹)">
              <input type="number" min="0" step="0.01" required value={stockForm.unitCost} onChange={(e) => setStockForm({ ...stockForm, unitCost: e.target.value })} />
            </Field>
            <Field label="Total Purchase Cost">
              <input readOnly value={rupees(calcTotalCost)} />
            </Field>
            <Field label="Purchase Date">
              <input type="date" required value={stockForm.date} onChange={(e) => setStockForm({ ...stockForm, date: e.target.value })} />
            </Field>
          </div>
          <div className="row">
            <button type="submit" className="btn sm">Calculate &amp; Save Stock</button>
          </div>
        </form>
      )}

      <div className="card stack">
        <h2>Food and stock across canteens</h2>
        {!rows ? (
          <Empty>Loading…</Empty>
        ) : !filtered.length ? (
          <Empty>No inventory items found.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Canteen</th>
                  <th>Price</th>
                  <th>In stock</th>
                  <th>Status</th>
                  <th>Menu</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => {
                  const status = Number(r.qty) <= 0 ? 'Out of Stock' : Number(r.qty) <= Number(r.threshold ?? 5) ? 'Low Stock' : 'In Stock';
                  const tone = Number(r.qty) <= 0 ? 'bad' : Number(r.qty) <= Number(r.threshold ?? 5) ? 'warn' : 'ok';
                  return (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td>{r.canteen}</td>
                      <td>{rupees(r.price)}</td>
                      <td><span className={`badge ${tone}`}>{r.qty}</span></td>
                      <td><span className={`badge ${tone}`}>{status}</span></td>
                      <td>{r.soldOut ? 'Sold out' : r.published ? 'Published' : 'Hidden'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {lowStockItems.length > 0 && (
        <div className="card stack">
          <h3>Low Stock Alerts</h3>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Food Name</th><th>Canteen</th><th>Available Qty</th><th>Min Threshold</th><th>Alert</th></tr></thead>
              <tbody>
                {lowStockItems.map((r) => (
                  <tr key={r.id}>
                    <td>{r.name}</td><td>{r.canteen}</td><td>{r.qty}</td><td>{r.threshold ?? 5}</td>
                    <td><span className="badge warn">Low Stock</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {outOfStockItems.length > 0 && (
        <div className="card stack">
          <h3>Out of Stock Items</h3>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Food Name</th><th>Canteen</th><th>Status</th></tr></thead>
              <tbody>
                {outOfStockItems.map((r) => (
                  <tr key={r.id}>
                    <td>{r.name}</td><td>{r.canteen}</td><td><span className="badge bad">Out of Stock</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export function PurchaseModule({ kind }: { kind: 'snack' | 'ingredient' }) {
  const [canteens, setCanteens] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [form, setForm] = useState({
    item: '',
    supplier: '',
    canteenId: '',
    qty: '',
    unit: kind === 'snack' ? 'pcs' : 'kg',
    unitCost: '',
    date: new Date().toISOString().slice(0, 10),
    notes: '',
  });
  const [notice, setNotice] = useState('');

  useEffect(() => {
    api('/admin/canteens').then(setCanteens).catch(() => {});
    if (kind === 'snack') api('/admin/inventory').then(setItems).catch(() => {});
  }, [kind]);

  const total = (Number(form.qty) || 0) * (Number(form.unitCost) || 0);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setNotice(
      `Calculated Total: ${rupees(total)}. Backend endpoint POST /api/admin/purchases (${kind}) is required to persist purchase records.`,
    );
  };

  return (
    <div className="stack">
      <form className="card stack" onSubmit={submit}>
        <h2>{kind === 'snack' ? 'Snack Purchase Entry' : 'Ingredient Purchase Entry'}</h2>
        {notice && <div className="notice">{notice}</div>}
        <div className="form-grid">
          <Field label={kind === 'snack' ? 'Food Item' : 'Ingredient Name'}>
            {kind === 'snack' ? (
              <select required value={form.item} onChange={(e) => setForm({ ...form, item: e.target.value })}>
                <option value="">Select food item</option>
                {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
              </select>
            ) : (
              <input required placeholder="e.g. Rice, Oil, Vegetables" value={form.item} onChange={(e) => setForm({ ...form, item: e.target.value })} />
            )}
          </Field>
          <Field label="Supplier">
            <input required placeholder="Supplier name" value={form.supplier} onChange={(e) => setForm({ ...form, supplier: e.target.value })} />
          </Field>
          <Field label="Canteen">
            <select required value={form.canteenId} onChange={(e) => setForm({ ...form, canteenId: e.target.value })}>
              <option value="">Select canteen</option>
              {canteens.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="Quantity Purchased">
            <input type="number" min="0.01" step="0.01" required value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} />
          </Field>
          <Field label="Unit">
            <input required value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} />
          </Field>
          <Field label="Unit Purchase Cost (₹)">
            <input type="number" min="0" step="0.01" required value={form.unitCost} onChange={(e) => setForm({ ...form, unitCost: e.target.value })} />
          </Field>
          <Field label="Total Purchase Cost">
            <input readOnly value={rupees(total)} />
          </Field>
          <Field label="Purchase Date">
            <input type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          </Field>
        </div>
        <button type="submit" className="btn sm">Record Purchase</button>
      </form>
      <div className="card stack">
        <h3>Purchase History</h3>
        <Empty>Connect GET /api/admin/purchases?type={kind} to display persisted purchase history.</Empty>
      </div>
    </div>
  );
}


export function SupplierManagementPage() {
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [notice, setNotice] = useState('');
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadSuppliers = async () => {
    try {
      const data = await api<any[]>('/purchases/suppliers');
      setSuppliers(data);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Failed to load suppliers');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSuppliers();
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setNotice('');
    setSaving(true);

    try {
      await api('/purchases/suppliers', {
        method: 'POST',
        body: {
          name: name.trim(),
          phone: contact.trim() || undefined,
        },
      });

      setNotice('Supplier added successfully!');
      setName('');
      setContact('');
      await loadSuppliers();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Failed to add supplier');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid g2">
      <form className="card stack" onSubmit={submit}>
        <h2>Add Supplier</h2>
        {notice && <div className="notice">{notice}</div>}

        <Field label="Supplier Name">
          <input required minLength={2} maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>

        <Field label="Contact Phone">
          <input maxLength={20}
            value={contact}
            onChange={(e) => setContact(e.target.value)}
          />
        </Field>

        <button type="submit" className="btn sm" disabled={saving}>
          {saving ? 'Saving...' : 'Add Supplier'}
        </button>
      </form>

      <div className="card stack">
        <h2>Suppliers</h2>

        {loading ? (
          <p>Loading suppliers...</p>
        ) : suppliers.length === 0 ? (
          <Empty>No suppliers added yet.</Empty>
        ) : (
          suppliers.map((supplier) => (
            <div className="notice" key={supplier.id}>
              <b>{supplier.name}</b>
              {supplier.phone && <p>Phone: {supplier.phone}</p>}
              {supplier.email && <p>Email: {supplier.email}</p>}
            </div>
          ))
        )}
      </div>
    </div>
  );
}


export function StockManagementPage() {
  const [opening, setOpening] = useState(0);
  const [received, setReceived] = useState(0);
  const [used, setUsed] = useState(0);
  const [wastage, setWastage] = useState(0);
  const closing = opening + received - used - wastage;

  return (
    <div className="stack">
      <div className="card soft stack">
        <h2>Closing Stock Preview Calculator</h2>
        <p className="small muted">Frontend preview: Closing = Opening + Received − Used − Wastage</p>
        <div className="form-grid">
          <Field label="Opening Stock"><input type="number" min="0" value={opening} onChange={(e) => setOpening(Number(e.target.value) || 0)} /></Field>
          <Field label="Received Stock"><input type="number" min="0" value={received} onChange={(e) => setReceived(Number(e.target.value) || 0)} /></Field>
          <Field label="Sold / Used Stock"><input type="number" min="0" value={used} onChange={(e) => setUsed(Number(e.target.value) || 0)} /></Field>
          <Field label="Wastage"><input type="number" min="0" value={wastage} onChange={(e) => setWastage(Number(e.target.value) || 0)} /></Field>
        </div>
        <div className="notice"><b>Preview Closing Stock:</b> {closing}</div>
      </div>
      <div className="card stack">
        <h3>Stock Movement History</h3>
        <Empty>Connect GET /api/admin/stock/history to view opening, received, used, wastage, and closing movements.</Empty>
      </div>
    </div>
  );
}

export function ProfitManagementPage() {
  const [sales, setSales] = useState<any[]>([]);
  useEffect(() => { api('/admin/reports/sales').then(setSales).catch(() => {}); }, []);
  const revenue = sales.reduce((a, s) => a + Number(s.sales ?? 0), 0);

  return (
    <div className="stack">
      <div className="grid g4">
        <div className="card stat"><b>{rupees(revenue)}</b>Total Sales Revenue</div>
        <div className="card stat"><b>Unavailable</b>Purchase Cost (API pending)</div>
        <div className="card stat"><b>Unavailable</b>COGS (API pending)</div>
        <div className="card stat"><b>Unavailable</b>Gross Profit &amp; Margin</div>
      </div>
      <div className="card stack">
        <h2>Profit Analysis</h2>
        <div className="notice">
          Actual sales revenue is loaded from <code>/api/admin/reports/sales</code>. Item-wise COGS and Gross Profit require backend purchase/costing data.
        </div>
      </div>
    </div>
  );
}

export function ReportsHubPage() {
  const [sales, setSales] = useState<any[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  useEffect(() => {
    api('/admin/reports/sales', { query: { from, to } }).then(setSales).catch(() => {});
  }, [from, to]);

  const totalRev = sales.reduce((a, s) => a + Number(s.sales ?? 0), 0);
  const totalOrders = sales.reduce((a, s) => a + Number(s.orders ?? 0), 0);
  const maxSales = Math.max(1, ...sales.map((s) => Number(s.sales ?? 0)));

  return (
    <div className="stack">
      <div className="row between">
        <div className="row">
          <Field label="From"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
        <button type="button" className="btn sm" onClick={() => window.print()}>Print / Save PDF</button>
      </div>

      <div className="card stack">
        <div className="row">
          <AAACETLogo college={null} size="sm" />
          <div>
            <b>AAA College of Engineering and Technology</b>
            <div className="small muted">Sales, Stock &amp; Purchase Summary Report</div>
          </div>
        </div>
        <div className="grid g3">
          <div className="card stat"><b>{totalOrders}</b>Total Orders</div>
          <div className="card stat"><b>{rupees(totalRev)}</b>Total Revenue</div>
          <div className="card stat"><b>{totalOrders > 0 ? rupees(totalRev / totalOrders) : rupees(0)}</b>Avg Order Value</div>
        </div>
        {!sales.length ? (
          <Empty>No sales records in this date range.</Empty>
        ) : (
          <div className="stack">
            <h3>Daily Sales Chart</h3>
            {sales.map((s, i) => (
              <div key={i} className="stack" style={{ gap: 4 }}>
                <div className="row between small">
                  <span>{String(s.date).slice(0, 10)} · {s.canteen}</span>
                  <b>{rupees(s.sales)} ({s.orders} orders)</b>
                </div>
                <div style={{ height: 10, borderRadius: 999, background: 'var(--light)', overflow: 'hidden' }}>
                  <div style={{ width: `${(Number(s.sales ?? 0) / maxSales) * 100}%`, height: '100%', background: 'var(--primary)' }} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
