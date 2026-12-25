import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, rupees } from '../api';
import { useCart, useCollege, useLive, useToast } from '../state';
import { Empty, FoodCard } from '../components/ui';

export default function Menu() {
  const { canteenId } = useParams();
  const cart = useCart();
  const toast = useToast();
  const { collegeId, select } = useCollege();
  const [data, setData] = useState<any>(null);
  const [cats, setCats] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [err, setErr] = useState('');

  const load = useCallback(
    () => api(`/canteens/${canteenId}/menu`, { query: { search: q.trim(), categoryId: cat } }).then(setData).catch((e) => setErr(e.message)),
    [canteenId, q, cat],
  );
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [load]);
  useLive(load, !!canteenId, 15000);
  useEffect(() => { if (data?.canteen?.collegeId) api(`/colleges/${data.canteen.collegeId}/categories`).then(setCats); }, [data?.canteen?.collegeId]);
  useEffect(() => {
    const cid = data?.canteen?.collegeId;
    if (cid && cid !== collegeId) api(`/colleges/${cid}`).then((c) => select(c.id, c.theme)).catch(() => {});
  }, [data?.canteen?.collegeId]); // eslint-disable-line

  const grouped = useMemo(() => {
    const m = new Map<string, any[]>();
    (data?.items ?? []).forEach((i: any) => {
      const k = i.categoryName ?? 'Other';
      m.set(k, [...(m.get(k) ?? []), i]);
    });
    return [...m];
  }, [data]);

  if (err) return <div className="page"><div className="error">{err}</div></div>;
  if (!data) return <div className="page"><Empty>Loading menu…</Empty></div>;

  const c = data.canteen;
  const add = (i: any) => {
    if (cart.add({ id: c.id, name: c.name }, { foodItemId: i.id, name: i.name, price: Number(i.price), imageUrl: i.imageUrl })) {
      toast(`${i.name} added to cart`);
    }
  };

  return (
    <div className="page">
      <div className="board">
        <div className="row between">
          <div>
            <h1>{c.name}</h1>
            <p className="sub muted">
              {c.location} · <span className={`status-dot ${c.isOpen ? '' : 'off'}`} />
              {c.isOpen ? 'Open for orders' : 'Closed right now'}
            </p>
          </div>
        </div>
        <div className="search">
          <input type="search" placeholder="Search food items…" aria-label="Search food" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="cats" role="group" aria-label="Categories">
          <button className={`cat ${cat === '' ? 'on' : ''}`} onClick={() => setCat('')}>All items</button>
          {cats.map((k) => (
            <button key={k.id} className={`cat ${cat === k.id ? 'on' : ''}`} onClick={() => setCat(k.id)}>{k.name}</button>
          ))}
        </div>
        {!data.items.length ? (
          <Empty>{q ? `No items match “${q}”.` : 'Nothing is published on this menu yet.'}</Empty>
        ) : (
          grouped.map(([name, items]) => (
            <section key={name}>
              <div className="chalk-cat">{name}</div>
              <div className="bfoods">
                {items.map((i: any) => {
                  const line = cart.canteenId === c.id ? cart.lines.find((l) => l.foodItemId === i.id) : undefined;
                  return (
                    <FoodCard
                      key={i.id}
                      item={i}
                      board
                      qty={line?.quantity ?? 0}
                      onAdd={add}
                      onSetQty={(q) => cart.setQty(i.id, q)}
                    />
                  );
                })}
              </div>
            </section>
          ))
        )}
      </div>
      {cart.count > 0 && cart.canteenId === c.id && (
        <div className="cartbar">
          <span><b>{cart.count}</b> item{cart.count > 1 ? 's' : ''} · {rupees(cart.subtotal)}</span>
          <Link className="btn red" to="/cart">View cart</Link>
        </div>
      )}
    </div>
  );
}
