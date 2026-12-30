import { useEffect, useState, type ReactNode } from 'react';
import { getAvailability } from '../availability';
import { api, imgUrl, rupees } from '../api';
import { useAuth, type Me } from '../state';

export const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="field"><span>{label}</span>{children}</label>;
export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;
export const ErrorBox = ({ msg }: { msg?: string }) => (msg ? <div className="error" role="alert">{msg}</div> : null);
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: [T, string][]; value: T; onChange: (t: T) => void }) {
  return <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={value === k} className={`tab ${value === k ? 'on' : ''}`} onClick={() => onChange(k)}>{l}</button>)}</div>;
}
const STATUS: Record<string, [string, string]> = {
  PLACED: ['Order placed', 'warn'], ACCEPTED: ['Accepted', 'blue'], PREPARING: ['Preparing', 'blue'], READY: ['Ready for pickup', 'ok'], COLLECTED: ['Collected', 'ok'], CANCELLED: ['Cancelled', 'bad'],
  PENDING: ['Payment pending', 'warn'], PAID: ['Paid', 'ok'], FAILED: ['Payment failed', 'bad'], REFUNDED: ['Refunded', 'bad'],
};
export const StatusBadge = ({ s }: { s: string }) => { const [l, c] = STATUS[s] ?? [s, '']; return <span className={`badge ${c}`}>{l}</span>; };

const palette = ['#263AA8', '#E52E20', '#14265C', '#B26A00', '#1D7A46'];
export function placeholder(name: string) {
  const c = palette[(name.charCodeAt(0) + name.length) % palette.length];
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='640' height='480'><rect width='640' height='480' fill='${c}' opacity='.14'/><circle cx='320' cy='230' r='96' fill='${c}' opacity='.25'/><text x='320' y='262' font-family='sans-serif' font-size='96' font-weight='800' text-anchor='middle' fill='${c}'>${(name[0] || '?').toUpperCase()}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
const FOOD_ASSET_MAP: Record<string, string> = {
  'plain dosa': '/assets/food/plain-dosa.webp',
  'masala dosa': '/assets/food/masala-dosa.webp',
  'onion dosa': '/assets/food/onion-dosa.webp',
  'chapati': '/assets/food/chapati.webp',
  'poori': '/assets/food/poori.webp',
  'pongal': '/assets/food/pongal.webp',
  'idli': '/assets/food/idli.webp',
  'vada': '/assets/food/vada.webp',
  'tea': '/assets/food/tea.webp',
  'coffee': '/assets/food/coffee.webp',
  'fresh juice': '/assets/food/fresh-juice.webp',
  'snacks': '/assets/food/snacks.webp',
};
export function FoodImage({ name, src, soldOut, veg }: { name: string; src?: string | null; soldOut?: boolean; veg?: boolean }) {
  const [bad, setBad] = useState(false);
  const resolved = src || FOOD_ASSET_MAP[name.trim().toLowerCase()] || null;
  return (
    <div className="pic">
      <img src={!resolved || bad ? placeholder(name) : imgUrl(resolved)} alt={name} loading="lazy" width={640} height={480} onError={() => setBad(true)} />
      {veg !== undefined && <span className={`veg ${veg ? '' : 'nonveg'}`} title={veg ? 'Vegetarian' : 'Non-vegetarian'} />}
      {soldOut && <div className="soldout-tag">Sold out</div>}
    </div>
  );
}
export function FoodCard({
  item,
  onAdd,
  qty = 0,
  onSetQty,
  board,
}: {
  item: any;
  onAdd?: (i: any) => void;
  qty?: number;
  onSetQty?: (n: number) => void;
  board?: boolean;
}) {
  const avail = getAvailability(item);
  if (board) {
    const resolved = item.imageUrl || FOOD_ASSET_MAP[item.name.trim().toLowerCase()] || null;
    return (
      <article className="bfood">
        <div className="bfood-thumb">
          {resolved ? (
            <img src={imgUrl(resolved)} alt={item.name} loading="lazy" width={56} height={56} />
          ) : (
            <span className="bfood-letter" aria-hidden="true">{item.name.trim()[0]?.toUpperCase() ?? '?'}</span>
          )}
        </div>
        <div className="bfood-info">
          <div className="bfood-head">
            <h3>{item.name}</h3>
            {item.categoryName && <span className="small muted">{item.categoryName}</span>}
          </div>
          {item.description && <p className="d" style={{ margin: 0 }}>{item.description}</p>}
        </div>
        <span className={`badge ${avail.tone}`}>{avail.label}</span>
        <span className="bprice">{rupees(item.price)}</span>
        <div className="bfood-ctrl">
          {qty > 0 && onSetQty ? (
            <Qty q={qty} set={onSetQty} />
          ) : (
            onAdd && (
              <button className="btn sm" disabled={!avail.available} onClick={() => onAdd(item)} aria-label={`Add ${item.name} to cart`}>
                Add
              </button>
            )
          )}
        </div>
      </article>
    );
  }
  return (
    <article className="food">
      <FoodImage name={item.name} src={item.imageUrl} soldOut={!avail.available} veg={item.isVeg} />
      <div className="body">
        <h3>{item.name}</h3>
        {item.categoryName && <span className="small muted">{item.categoryName}</span>}
        <p className="desc" style={{ margin: 0 }}>{item.description}</p>
        <span className={`badge ${avail.tone}`} style={{ alignSelf: 'flex-start' }}>{avail.label}</span>
        <div className="foot">
          <span className="price">{rupees(item.price)}</span>
          {qty > 0 && onSetQty ? (
            <Qty q={qty} set={onSetQty} />
          ) : (
            onAdd && (
              <button className="btn sm" disabled={!avail.available} onClick={() => onAdd(item)} aria-label={`Add ${item.name} to cart`}>
                Add
              </button>
            )
          )}
        </div>
      </div>
    </article>
  );
}
export const Qty = ({ q, set }: { q: number; set: (n: number) => void }) => (
  <div className="qty">
    <button type="button" aria-label="Decrease" onClick={() => set(Math.max(0, q - 1))}>−</button>
    <span>{q}</span>
    <button type="button" aria-label="Increase" disabled={q >= 20} onClick={() => set(Math.min(20, q + 1))}>+</button>
  </div>
);

/** Canteens the signed-in staff member can work in (admins: all in their college). */
export function useStaffCanteens(user: Me | null) {
  const [list, setList] = useState<any[]>([]); const [sel, setSel] = useState<string>('');
  useEffect(() => {
    if (!user?.collegeId) return;
    api(`/colleges/${user.collegeId}/canteens`).then((all: any[]) => {
      const isAdmin = user.roles.includes('COLLEGE_ADMIN');
      const mine = isAdmin ? all : all.filter((c) => user.canteenPermissions.some((p) => p.canteenId === c.id));
      setList(mine); setSel((s) => s || mine[0]?.id || '');
    }).catch(() => {});
  }, [user]);
  return { canteens: list, canteenId: sel, setCanteenId: setSel };
}
export function CanteenPicker({ canteens, value, onChange }: { canteens: any[]; value: string; onChange: (id: string) => void }) {
  if (canteens.length <= 1) return <span className="badge blue">{canteens[0]?.name ?? 'No canteen assigned'}</span>;
  return <select aria-label="Canteen" style={{ width: 'auto' }} value={value} onChange={(e) => onChange(e.target.value)}>{canteens.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>;
}
export function OrderLines({ o }: { o: any }) {
  return <div>{o.items.map((i: any) => <div className="line" key={i.id}><span>{i.quantity} × {i.nameSnapshot}</span><span>{rupees(i.lineTotal)}</span></div>)}<div className="line"><b>Total</b><b>{rupees(o.total)}</b></div></div>;
}
export function useRequireUser() { return useAuth(); }
