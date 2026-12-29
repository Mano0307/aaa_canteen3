import { useEffect, useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { api, ApiError, errMsg } from '../api';
import { AppShell } from '../components/Layouts';

export default function Feedback() {
  const { id } = useParams();
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [saved, setSaved] = useState<any>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id) return;
    api<any>(`/orders/${id}/feedback`).then((fb) => {
      if (fb) setSaved(fb);
    }).catch(() => {});
  }, [id]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!id || rating < 1) { setErr('Please select a star rating'); return; }
    setErr(''); setBusy(true);
    try {
      await api(`/orders/${id}/feedback`, {
        method: 'POST',
        body: JSON.stringify({ rating, comment: comment.trim() || undefined }),
      });
      setSaved({ rating, comment: comment.trim() });
    } catch (x) {
      if (x instanceof ApiError && x.status === 409) {
        setErr('You can review after collecting the order');
      } else {
        setErr(errMsg(x));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell title="Rate your order">
      <div className="card stack" style={{ maxWidth: 520, margin: 'auto' }}>
        <h2 style={{ margin: 0 }}>Order feedback</h2>
        {saved ? (
          <div className="stack">
            <p className="ok" role="status">Thank you for your feedback!</p>
            <p>Rating: {'★'.repeat(saved.rating)}{'☆'.repeat(5 - saved.rating)}</p>
            {saved.comment && <p className="muted">{saved.comment}</p>}
          </div>
        ) : (
          <form className="stack" onSubmit={submit}>
            {err && <div className="error" role="alert">{err}</div>}
            <div className="row" role="group" aria-label="Star rating" style={{ gap: 8 }}>
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  className="btn ghost"
                  aria-label={`${n} star${n > 1 ? 's' : ''}`}
                  aria-pressed={rating === n}
                  onClick={() => setRating(n)}
                  style={{ fontSize: '1.6rem', color: n <= rating ? '#f59e0b' : '#cbd5e1', padding: '4px 8px' }}
                >
                  ★
                </button>
              ))}
            </div>
            <label className="field">
              <span>Comment (optional, max 500 chars)</span>
              <textarea
                rows={4}
                maxLength={500}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="How was your food and pickup experience?"
              />
            </label>
            <button className="btn" disabled={busy}>{busy ? 'Submitting…' : 'Submit'}</button>
          </form>
        )}
      </div>
    </AppShell>
  );
}
