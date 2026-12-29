import { useEffect, useState } from 'react';
import { api, errMsg, rupees, when } from '../api';
import { AppShell } from '../components/Layouts';
import { useAuth } from '../state';

export default function StaffPickup() {
  const { user } = useAuth();
  const canteenId = (user as any)?.canteenId ?? (user as any)?.canteenIds?.[0];
  const [orders, setOrders] = useState<any[]>([]);
  const [err, setErr] = useState('');

  const load = async () => {
    if (!canteenId) return;
    try {
      setOrders(await api<any[]>(`/canteens/${canteenId}/orders`));
      setErr('');
    } catch (x) {
      setErr(errMsg(x));
    }
  };

  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [canteenId]);

  const markPaid = async (orderId: string) => {
    try {
      await api(`/orders/${orderId}/payment`, { body: { status: 'PAID' } });
      await load();
    } catch (x) {
      setErr(errMsg(x));
    }
  };

  const setStatus = async (orderId: string, status: 'ACCEPTED' | 'PREPARING' | 'READY') => {
    try {
      await api(`/orders/${orderId}/status`, { body: { status } });
      await load();
    } catch (x) {
      setErr(errMsg(x));
    }
  };

  const markCompleted = async (tokenCode: string) => {
    if (!canteenId || !tokenCode) return;
    try {
      await api(`/canteens/${canteenId}/collection/confirm`, { body: { token: tokenCode } });
      await load();
    } catch (x) {
      setErr(errMsg(x));
    }
  };

  return (
    <AppShell title="Pickup Queue">
      <div className="stack">
        {err && <div className="error" role="alert">{err}</div>}
        {orders.length === 0 ? (
          <div className="card"><p className="muted" style={{ margin: 0 }}>No orders today.</p></div>
        ) : (
          orders.map((o) => (
            <div key={o.id} className="card stack" style={{ gap: 8 }}>
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <b>{o.orderNo}</b> · <span className="muted">{o.status}</span> · {rupees(o.total)}
                </div>
                <div className="small muted">{when(o.placedAt)} · Token {o.tokenCode ?? '—'}</div>
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {o.payment?.status !== 'PAID' && (
                  <button type="button" className="btn ghost" onClick={() => markPaid(o.id)}>Mark paid</button>
                )}
                {o.status === 'PLACED' && (
                  <button type="button" className="btn ghost" onClick={() => setStatus(o.id, 'ACCEPTED')}>Accept</button>
                )}
                {(o.status === 'PLACED' || o.status === 'ACCEPTED') && (
                  <button type="button" className="btn ghost" onClick={() => setStatus(o.id, 'PREPARING')}>Start preparing</button>
                )}
                {o.status === 'PREPARING' && (
                  <button type="button" className="btn" onClick={() => setStatus(o.id, 'READY')}>Mark ready</button>
                )}
                {o.status === 'READY' && o.tokenCode && (
                  <button type="button" className="btn" onClick={() => markCompleted(o.tokenCode)}>Completed</button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </AppShell>
  );
}
