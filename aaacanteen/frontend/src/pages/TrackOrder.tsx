import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, errMsg, rupees, when } from '../api';
import { AppShell } from '../components/Layouts';

const STEPS = [
  { key: 'confirmed', label: 'Order Confirmed' },
  { key: 'preparing', label: 'Preparing' },
  { key: 'ready', label: 'Ready for Pickup' },
  { key: 'collected', label: 'Collected' },
];

function stepIndex(status: string) {
  if (status === 'COLLECTED') return 3;
  if (status === 'READY') return 2;
  if (status === 'PREPARING' || status === 'ACCEPTED') return 1;
  return 0;
}

export default function TrackPage() {
  const nav = useNavigate();
  const [orderNo, setOrderNo] = useState('');
  const [phone, setPhone] = useState('');
  const [order, setOrder] = useState<any>(null);
  const [fading, setFading] = useState(false);
  const [fillPct, setFillPct] = useState(0);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const current = order ? stepIndex(order.status) : -1;
  const cancelled = order?.status === 'CANCELLED';

  useEffect(() => {
    if (!order || cancelled) {
      setFillPct(0);
      return;
    }
    setFillPct(0);
    const id = requestAnimationFrame(() => {
      setFillPct((current / (STEPS.length - 1)) * 100);
    });
    return () => cancelAnimationFrame(id);
  }, [order, cancelled, current]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(''); setOrder(null); setBusy(true);
    try {
      const q = new URLSearchParams({ orderNo: orderNo.trim().toUpperCase(), phone: phone.trim() });
      const data = await api<any>(`/guest/track?${q.toString()}`);
      if (data?.trackingSlug) {
        nav(`/track/${data.trackingSlug}`);
        return;
      }
      setFading(true);
      setTimeout(() => {
        setOrder(data);
        setFading(false);
      }, 400);
    } catch (x) {
      setErr(errMsg(x));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell title="Track order">
      <style>{`
        .trk-card { background:#fff; border-radius:18px; box-shadow:0 6px 14px rgba(20,38,92,.11); padding:20px; }
        .trk-token { font-size:clamp(2rem,6vw,2.8rem); font-weight:800; letter-spacing:.25em; text-align:center; color:#14265C; }
        .trk-steps { list-style:none; margin:0; padding:0; position:relative; }
        .trk-steps li { position:relative; padding:0 0 22px 40px; color:#5d6078; transition:color .4s ease; }
        .trk-steps li::before { content:''; position:absolute; left:11px; top:24px; bottom:-2px; width:2px; background:rgba(20,38,92,.15); }
        .trk-steps li:last-child::before { display:none; }
        .trk-steps li .dot { position:absolute; left:0; top:0; width:24px; height:24px; border-radius:50%; background:#F4F6FC; display:grid; place-items:center; font-size:.75rem; transition:background .5s ease, transform .5s ease; }
        .trk-steps li.done { color:#252638; }
        .trk-steps li.done.collected { color:#1d7a46; font-weight:700; }
        .trk-steps li.done .dot { background:#1d7a46; color:#fff; animation:stepPop .45s ease both; }
        .trk-steps li.now { color:#263AA8; font-weight:700; }
        .trk-steps li.now .dot { background:#263AA8; color:#fff; animation:trkPulse 1.6s ease-in-out infinite; }
        .trk-steps li.done::before { background:#1d7a46; transition:background .6s ease; }
        .trk-fill { position:absolute; left:11px; top:12px; width:2px; background:#1d7a46; transition:height .8s ease; pointer-events:none; z-index:0; }
        .trk-steps li .dot { z-index:1; }
        @keyframes stepPop { 0% { transform:scale(.75); } 60% { transform:scale(1.18); } 100% { transform:scale(1.05); } }
        @keyframes trkPulse { 0%,100% { box-shadow:0 0 0 0 rgba(38,58,168,.35);} 50% { box-shadow:0 0 0 7px rgba(38,58,168,0);} }
        @keyframes trkIn { from { opacity:0; transform:translateY(12px);} to { opacity:1; transform:none;} }
        .trk-in { animation:trkIn .5s ease both; }
        @media (prefers-reduced-motion: reduce) { .trk-steps *, .trk-in { animation:none !important; transition:none !important; } }
      `}</style>

      <div className="stack" style={{ minHeight: '70vh', display: 'flex', flexDirection: 'column', justifyContent: order ? 'flex-start' : 'center' }}>
        {!order && (
          <form
            className="trk-card stack"
            onSubmit={submit}
            style={{
              maxWidth: 520,
              width: '100%',
              margin: 'auto',
              opacity: fading ? 0 : 1,
              transition: 'opacity 400ms ease',
            }}
          >
            <h2 style={{ margin: 0 }}>Track your order</h2>
            {err && <div className="error" role="alert">{err}</div>}
            <label className="field"><span>Order number (e.g. AAA-261229-1001)</span>
              <input required value={orderNo} onChange={(e) => setOrderNo(e.target.value)} />
            </label>
            <label className="field"><span>Phone number used for the order</span>
              <input type="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} />
            </label>
            <button className="btn block" disabled={busy}>{busy ? 'Checking…' : 'Track order'}</button>
          </form>
        )}

        {order && (
          <div className="grid g3 trk-in">
            <div className="trk-card stack">
              <p className="muted" style={{ textAlign: 'center', margin: 0 }}>Show this token at {order.canteenName}</p>
              <div className="trk-token">{order.tokenCode ?? '—'}</div>
              {order.qr && <img src={order.qr} alt="Token QR code" style={{ width: 200, height: 200, margin: '0 auto' }} />}
              <p className="small muted" style={{ textAlign: 'center' }}>One-time token: it stops working once collected.</p>
            </div>

            <div className="trk-card">
              <h2 style={{ marginTop: 0 }}>Progress</h2>
              {cancelled ? (
                <div className="error">This order was cancelled.</div>
              ) : (
                <ol className="trk-steps">
                  <div className="trk-fill" style={{ height: `calc(${fillPct}% - ${fillPct > 0 ? 12 : 0}px)` }} aria-hidden="true" />
                  {STEPS.map((s, i) => {
                    const isDone = order.status === 'COLLECTED' ? i <= current : i < current;
                    const isNow = order.status !== 'COLLECTED' && i === current;
                    const cls = isDone ? (s.key === 'collected' ? 'done collected' : 'done') : isNow ? 'now' : '';
                    return (
                      <li key={s.key} className={cls}>
                        <span className="dot">{isDone ? '✓' : i + 1}</span>
                        {s.label}
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>

            <div className="trk-card stack">
              <h2 style={{ marginTop: 0 }}>Items</h2>
              <p className="small muted" style={{ margin: 0 }}>{order.canteenName}</p>
              {order.items.map((i: any) => (
                <div className="line" key={i.id}><span>{i.quantity} × {i.nameSnapshot}</span><span>{rupees(i.lineTotal)}</span></div>
              ))}
              <div className="line"><b>Total</b><b>{rupees(order.total)}</b></div>
              <p className="small muted">Placed {when(order.placedAt)}</p>
              {order.updatedAt && <p className="small muted">Last updated {when(order.updatedAt)}</p>}
              {order.payment && (
                <p>Payment: <b>{order.payment.status}</b> {order.payment.method}{order.payment.isDemo ? ' (demo)' : ''}</p>
              )}
              {order.status === 'COLLECTED' && (
                <Link className="btn" to={`/feedback/${order.id}`}>Rate your order</Link>
              )}
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}