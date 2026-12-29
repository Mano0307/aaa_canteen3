import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errMsg, rupees } from '../api';
import { useCart } from '../state';
import { guestSessionId, saveActive } from '../lib/guestSession';

export default function GuestCheckout() {
  const nav = useNavigate();
  const { canteenId, canteenName, lines, clear } = useCart();
  const total = lines.reduce((s: number, l: any) => s + Number(l.price) * l.quantity, 0);
  const [guestName, setGuestName] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [prebook, setPrebook] = useState(false);
  const [pickupTime, setPickupTime] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'UPI' | 'CASH'>('CASH');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const togglePrebook = (checked: boolean) => {
    setPrebook(checked);
    if (checked) setPaymentMethod('UPI');
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canteenId || !lines.length) {
      setErr('Your cart is empty');
      return;
    }
    setErr('');
    setBusy(true);
    try {
      const res = await api<{ slug: string; orderNo: string; tokenCode: string }>('/guest/orders', {
        body: {
          canteenId,
          items: lines.map((l: any) => ({ foodItemId: l.foodItemId, quantity: l.quantity })),
          paymentMethod,
          guestName: guestName.trim(),
          guestPhone: guestPhone.trim(),
          pickupTime: prebook && pickupTime ? new Date(pickupTime).toISOString() : undefined,
          guestSessionId: guestSessionId(),
        },
      });
      saveActive({ slug: res.slug, orderNo: res.orderNo, savedAt: Date.now() });
      clear();
      nav(`/track/${res.slug}`);
    } catch (x) {
      setErr(errMsg(x));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="container" style={{ maxWidth: 560, padding: '24px 16px' }}>
      <form className="card stack" onSubmit={submit}>
        <h1 style={{ margin: 0 }}>Guest Checkout</h1>
        {canteenName && <p className="muted" style={{ margin: 0 }}>{canteenName} · Total {rupees(total)}</p>}
        {err && <div className="error" role="alert">{err}</div>}
        <label className="field">
          <span>Guest name</span>
          <input required minLength={2} value={guestName} onChange={(e) => setGuestName(e.target.value)} />
        </label>
        <label className="field">
          <span>Phone number</span>
          <input type="tel" required value={guestPhone} onChange={(e) => setGuestPhone(e.target.value)} />
        </label>
        <label className="row" style={{ gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={prebook} onChange={(e) => togglePrebook(e.target.checked)} />
          <span>Pre-book for a later pickup time (UPI only)</span>
        </label>
        {prebook && (
          <label className="field">
            <span>Pickup time</span>
            <input type="datetime-local" required value={pickupTime} onChange={(e) => setPickupTime(e.target.value)} />
          </label>
        )}
        <div className="stack" style={{ gap: 6 }}>
          <span>Payment method</span>
          <label className="row" style={{ gap: 8, alignItems: 'center' }}>
            <input
              type="radio"
              name="paymentMethod"
              value="UPI"
              checked={paymentMethod === 'UPI'}
              onChange={() => setPaymentMethod('UPI')}
            />
            <span>Pay at counter (UPI QR)</span>
          </label>
          <label className="row" style={{ gap: 8, alignItems: 'center' }}>
            <input
              type="radio"
              name="paymentMethod"
              value="CASH"
              disabled={prebook}
              checked={paymentMethod === 'CASH'}
              onChange={() => setPaymentMethod('CASH')}
            />
            <span>Cash at counter</span>
          </label>
        </div>
        <button className="btn block" disabled={busy}>{busy ? 'Placing order…' : 'Place Order'}</button>
      </form>
    </div>
  );
}
