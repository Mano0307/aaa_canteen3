import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, ApiError, errMsg, rupees, when } from '../api';
import { dropActive } from '../lib/guestSession';

const STEPS = ['Pending Payment', 'Preparing', 'Ready for Pickup', 'Completed'];

function guestStepIndex(order: any): number {
  if (order.status === 'COLLECTED') return 3;
  if (order.status === 'READY') return 2;
  if (order.status === 'PREPARING' || order.status === 'ACCEPTED') return 1;
  return 0;
}

function notifyReady(orderNo: string) {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      gain.gain.setValueAtTime(0.15, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.35);
    }
  } catch { /* ignore audio errors */ }

  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification('Order Ready for Pickup', { body: `${orderNo} is ready at the counter.` });
    }
  } catch { /* ignore notification errors */ }
}

export default function GuestTrack() {
  const { slug } = useParams();
  const [order, setOrder] = useState<any>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [err, setErr] = useState('');
  const [perm, setPerm] = useState<string>(typeof Notification !== 'undefined' ? Notification.permission : 'default');
  const alertedReady = useRef(false);

  useEffect(() => {
    if (!slug) return;
    let active = true;
    const load = async () => {
      try {
        const data = await api<any>(`/guest/track/${slug}`);
        if (!active) return;
        setOrder(data);
        setUnavailable(false);
        setErr('');
        if (data.status === 'READY' && !alertedReady.current) {
          alertedReady.current = true;
          notifyReady(data.orderNo);
        }
      } catch (x) {
        if (!active) return;
        if (x instanceof ApiError && x.status === 404) {
          dropActive(slug);
          setUnavailable(true);
        } else {
          setErr(errMsg(x));
        }
      }
    };
    load();
    const t = setInterval(load, 5000);
    return () => { active = false; clearInterval(t); };
  }, [slug]);

  const enableAlerts = async () => {
    if (typeof Notification === 'undefined') return;
    const res = await Notification.requestPermission();
    setPerm(res);
  };

  if (unavailable) {
    return (
      <div className="container" style={{ maxWidth: 560, padding: '24px 16px' }}>
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Order unavailable</h2>
          <p>This order is no longer available</p>
        </div>
      </div>
    );
  }

  if (err) {
    return (
      <div className="container" style={{ maxWidth: 560, padding: '24px 16px' }}>
        <div className="error" role="alert">{err}</div>
      </div>
    );
  }

  if (!order) {
    return (
      <div className="container" style={{ maxWidth: 560, padding: '24px 16px' }}>
        <p className="muted">Loading order…</p>
      </div>
    );
  }

  const idx = guestStepIndex(order);

  return (
    <div className="container stack" style={{ maxWidth: 720, padding: '24px 16px' }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <h1 style={{ margin: 0 }}>Order {order.orderNo}</h1>
        {perm !== 'granted' && (
          <button type="button" className="btn ghost" onClick={enableAlerts}>Enable alerts</button>
        )}
      </div>

      <div className="card stack" style={{ textAlign: 'center' }}>
        <p className="muted" style={{ margin: 0 }}>Pickup token · {order.canteenName}</p>
        <div style={{ fontSize: '2.5rem', fontWeight: 800, letterSpacing: '0.25em', color: '#14265C' }}>
          {order.tokenCode ?? '—'}
        </div>
        {order.qr && <img src={order.qr} alt="Pickup QR code" style={{ width: 200, height: 200, margin: '0 auto' }} />}
      </div>

      <div className="card stack">
        <h2 style={{ margin: 0 }}>Progress</h2>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {STEPS.map((label, i) => (
            <div
              key={label}
              style={{
                flex: '1 1 120px',
                padding: '10px 12px',
                borderRadius: 10,
                background: i <= idx ? '#1d7a46' : '#f1f5f9',
                color: i <= idx ? '#fff' : '#475569',
                fontWeight: i === idx ? 700 : 500,
                textAlign: 'center',
              }}
            >
              {label}
            </div>
          ))}
        </div>
      </div>

      <div className="card stack">
        <h2 style={{ margin: 0 }}>Order summary</h2>
        {order.items?.map((i: any) => (
          <div className="line" key={i.id}>
            <span>{i.quantity} × {i.nameSnapshot}</span>
            <span>{rupees(i.lineTotal)}</span>
          </div>
        ))}
        <div className="line"><b>Total</b><b>{rupees(order.total)}</b></div>
        <p className="small muted">Placed {when(order.placedAt)}</p>
      </div>
    </div>
  );
}
