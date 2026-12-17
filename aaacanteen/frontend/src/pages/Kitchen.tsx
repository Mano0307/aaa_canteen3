import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, errMsg, when } from '../api';
import { useAuth, useLive, useToast } from '../state';
import { AppShell } from '../components/Layouts';
import { CanteenPicker, Empty, OrderLines, StatusBadge, Tabs, useStaffCanteens } from '../components/ui';

type S = 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'READY';
const NEXT: Record<S, [string, string] | null> = { PLACED: ['ACCEPTED', 'Accept order'], ACCEPTED: ['PREPARING', 'Start preparing'], PREPARING: ['READY', 'Mark ready'], READY: null };
const LABEL: Record<S, string> = { PLACED: 'New', ACCEPTED: 'Accepted', PREPARING: 'Preparing', READY: 'Ready' };

export function Kitchen() {
  const { user } = useAuth(); const toast = useToast(); const { canteens, canteenId, setCanteenId } = useStaffCanteens(user);
  const [rows, setRows] = useState<any[]>([]); const [tab, setTab] = useState<S>('PLACED'); const [busy, setBusy] = useState('');
  const load = useCallback(() => { if (canteenId) api(`/canteens/${canteenId}/orders`, { query: { status: 'PLACED,ACCEPTED,PREPARING,READY' } }).then(setRows).catch(() => {}); }, [canteenId]);
  useEffect(() => { load(); }, [load]); const live = useLive(load, !!canteenId, 8000);
  const go = async (o: any) => { const n = NEXT[o.status as S]; if (!n) return; setBusy(o.id); try { await api(`/orders/${o.id}/status`, { body: { status: n[0] } }); load(); } catch (e) { toast(errMsg(e), 'err'); load(); } finally { setBusy(''); } };
  const count = (s: S) => rows.filter((r) => r.status === s).length; const shown = rows.filter((r) => r.status === tab).reverse();
  return (
    <AppShell title="Kitchen">
      <div className="kitchen stack">
        <div className="row between"><CanteenPicker canteens={canteens} value={canteenId} onChange={setCanteenId} /><span className={`badge ${live ? 'ok' : 'warn'}`}>{live ? '● Live updates' : 'Refreshing every 8s'}</span></div>
        <Tabs tabs={(Object.keys(LABEL) as S[]).map((s) => [s, `${LABEL[s]} (${count(s)})`] as [S, string])} value={tab} onChange={setTab} />
        {!shown.length ? <Empty>No {LABEL[tab].toLowerCase()} orders.</Empty> : shown.map((o) => (
          <div key={o.id} className={`kcard ${o.status}`}><div className="row between"><span className="tok">{o.tokenCode}</span><span className="small muted">{o.orderNo}</span></div>
            <div className="small muted">{o.pickupTime ? `Pickup ${when(o.pickupTime)}` : 'As soon as ready'} · placed {when(o.placedAt)}</div>
            <div className="stack" style={{ margin: '10px 0' }}>{o.items.map((i: any) => <div key={i.id} className="qtybig">{i.quantity} × {i.nameSnapshot}</div>)}{o.notes && <div className="notice">Note: {o.notes}</div>}</div>
            {NEXT[o.status as S] ? <button className="btn" disabled={busy === o.id} onClick={() => go(o)}>{NEXT[o.status as S]![1]}</button> : <StatusBadge s="READY" />}</div>))}
      </div>
    </AppShell>
  );
}

const RESULT: Record<string, [string, string]> = {
  SUCCESS: ['ok', 'Valid token — order is ready and paid.'], INVALID_TOKEN: ['bad', 'Invalid token. Check the code and try again.'], ALREADY_COLLECTED: ['bad', 'Already collected. This token cannot be used again.'],
  NOT_READY: ['warn', 'Not ready yet. The kitchen has not marked this order ready.'], PAYMENT_PENDING: ['warn', 'Payment pending. Record the payment at the counter first.'], WRONG_CANTEEN: ['bad', 'Wrong canteen. This token belongs to a different canteen.'], UNAUTHORISED: ['bad', 'You are not authorised to collect orders here.'],
};
export function Collection() {
  const { user } = useAuth(); const toast = useToast(); const { canteens, canteenId, setCanteenId } = useStaffCanteens(user);
  const [token, setToken] = useState(''); const [res, setRes] = useState<any>(null); const [ready, setReady] = useState<any[]>([]); const [hist, setHist] = useState<any[]>([]); const [scan, setScan] = useState(false);
  const load = useCallback(() => { if (!canteenId) return; api(`/canteens/${canteenId}/collection/ready`).then(setReady).catch(() => {}); api(`/canteens/${canteenId}/collection/history`).then(setHist).catch(() => {}); }, [canteenId]);
  useEffect(() => { load(); }, [load]); const live = useLive(load, !!canteenId, 8000);
  const call = async (kind: 'verify' | 'confirm', code = token) => { setRes(null); try { const r = await api(`/canteens/${canteenId}/collection/${kind}`, { body: { token: code } }); setRes({ ...r, kind }); if (kind === 'confirm') { toast('Collection confirmed'); setToken(''); } } catch (e: any) { setRes({ result: e.body?.result ?? 'UNAUTHORISED', details: e.body?.details, message: e.message, kind }); } load(); };
  const submit = (e: FormEvent) => { e.preventDefault(); call('verify'); };
  const [kind, text] = RESULT[res?.result] ?? ['bad', res?.message ?? ''];
  return (
    <AppShell title="Collection">
      <div className="stack">
        <div className="row between"><CanteenPicker canteens={canteens} value={canteenId} onChange={setCanteenId} /><span className="small muted">{live ? '● Live' : 'Auto-refreshing'}</span></div>
        <div className="grid g2">
          <div className="card stack"><h2>Verify token</h2>
            <form className="row" onSubmit={submit}><input autoFocus placeholder="Enter token, e.g. K7M2QX" aria-label="Token" value={token} onChange={(e) => setToken(e.target.value.toUpperCase())} maxLength={30} style={{ flex: 1, fontSize: '1.2rem', letterSpacing: '.15em' }} /><button className="btn" disabled={token.trim().length < 4}>Verify</button></form>
            <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => setScan((s) => !s)}>{scan ? 'Close scanner' : 'Scan QR with camera'}</button>
            {scan && <Scanner onCode={(c) => { setScan(false); setToken(c.replace(/^AAAC:/, '')); call('verify', c); }} />}
            {res && <div className={`result ${kind}`} role="alert">{text}</div>}
            {res?.result === 'SUCCESS' && res.kind === 'verify' && res.details && <div className="stack"><OrderLines o={res.details} /><div className="row"><StatusBadge s={res.details.payment.status} /><span className="small muted">{res.details.guestName ?? 'Customer'}</span></div><button className="btn red" onClick={() => call('confirm')}>Confirm collection</button></div>}
            {res?.kind === 'confirm' && res.result === 'SUCCESS' && <div className="small muted">Order {res.order?.orderNo} handed over.</div>}
          </div>
          <div className="card stack"><h2>Ready for collection ({ready.length})</h2>{!ready.length ? <Empty>No orders waiting.</Empty> : ready.map((o) => <div className="line" key={o.id}><div><b>{o.tokenCode}</b> <span className="small muted">{o.orderNo}</span><div className="small">{o.items.map((i: any) => `${i.quantity} × ${i.nameSnapshot}`).join(', ')}</div></div><div className="stack"><StatusBadge s={o.payment.status} /><button className="btn sm" onClick={() => { setToken(o.tokenCode); call('verify', o.tokenCode); }}>Verify</button></div></div>)}</div>
        </div>
        <div className="card stack"><h2>Collection history</h2><div className="table-wrap"><table><thead><tr><th>Time</th><th>Token</th><th>Result</th><th>Staff</th></tr></thead><tbody>{hist.map((h) => <tr key={h.log.id}><td>{new Date(h.log.createdAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</td><td>{h.log.tokenInput}</td><td><span className={`badge ${h.log.result === 'SUCCESS' ? 'ok' : 'bad'}`}>{h.log.result.replace('_', ' ').toLowerCase()}</span></td><td>{h.staffName}</td></tr>)}</tbody></table></div></div>
      </div>
    </AppShell>
  );
}

type OpsSection = 'overview' | 'kitchen' | 'ready' | 'verify' | 'history';

export function CanteenOperations() {
  const { user } = useAuth();
  const toast = useToast();
  const { canteens, canteenId, setCanteenId } = useStaffCanteens(user);
  const [section, setSection] = useState<OpsSection>('overview');
  const [orders, setOrders] = useState<any[]>([]);
  const [ready, setReady] = useState<any[]>([]);
  const [hist, setHist] = useState<any[]>([]);
  const [tab, setTab] = useState<S>('PLACED');
  const [busy, setBusy] = useState('');
  const [token, setToken] = useState('');
  const [res, setRes] = useState<any>(null);
  const [scan, setScan] = useState(false);

  const load = useCallback(() => {
    if (!canteenId) return;
    api(`/canteens/${canteenId}/orders`, { query: { status: 'PLACED,ACCEPTED,PREPARING,READY' } }).then(setOrders).catch(() => {});
    api(`/canteens/${canteenId}/collection/ready`).then(setReady).catch(() => {});
    api(`/canteens/${canteenId}/collection/history`).then(setHist).catch(() => {});
  }, [canteenId]);

  useEffect(() => { load(); }, [load]);
  const live = useLive(load, !!canteenId, 8000);

  const go = async (o: any) => {
    const n = NEXT[o.status as S];
    if (!n) return;
    setBusy(o.id);
    try {
      await api(`/orders/${o.id}/status`, { body: { status: n[0] } });
      load();
    } catch (e) {
      toast(errMsg(e), 'err');
      load();
    } finally {
      setBusy('');
    }
  };

  const call = async (kind: 'verify' | 'confirm', code = token) => {
    setRes(null);
    try {
      const r = await api(`/canteens/${canteenId}/collection/${kind}`, { body: { token: code } });
      setRes({ ...r, kind });
      if (kind === 'confirm') {
        toast('Collection confirmed');
        setToken('');
      }
    } catch (e: any) {
      setRes({ result: e.body?.result ?? 'UNAUTHORISED', details: e.body?.details, message: e.message, kind });
    }
    load();
  };

  const count = (s: S) => orders.filter((r) => r.status === s).length;
  const shown = orders.filter((r) => r.status === tab).reverse();
  const [kind, text] = RESULT[res?.result] ?? ['bad', res?.message ?? ''];

  return (
    <AppShell title="Canteen Operations">
      <div className="stack">
        <div className="row between">
          <CanteenPicker canteens={canteens} value={canteenId} onChange={setCanteenId} />
          <span className={`badge ${live ? 'ok' : 'warn'}`}>{live ? '● Live updates' : 'Refreshing every 8s'}</span>
        </div>

        <Tabs
          value={section}
          onChange={setSection}
          tabs={[
            ['overview', 'Overview'],
            ['kitchen', `Kitchen Queue (${count('PLACED') + count('ACCEPTED') + count('PREPARING')})`],
            ['ready', `Ready for Collection (${ready.length})`],
            ['verify', 'Token Verification'],
            ['history', 'Collection History'],
          ]}
        />

        {section === 'overview' && (
          <div className="grid g4">
            <button className="card stat" style={{ border: 0, cursor: 'pointer' }} onClick={() => { setSection('kitchen'); setTab('PLACED'); }}>
              <b>{count('PLACED')}</b>Placed
            </button>
            <button className="card stat" style={{ border: 0, cursor: 'pointer' }} onClick={() => { setSection('kitchen'); setTab('PREPARING'); }}>
              <b>{count('ACCEPTED') + count('PREPARING')}</b>In Preparation
            </button>
            <button className="card stat" style={{ border: 0, cursor: 'pointer' }} onClick={() => setSection('ready')}>
              <b>{ready.length}</b>Ready for Collection
            </button>
            <button className="card stat" style={{ border: 0, cursor: 'pointer' }} onClick={() => setSection('history')}>
              <b>{hist.filter((h) => h.log.result === 'SUCCESS').length}</b>Collected
            </button>
          </div>
        )}

        {section === 'kitchen' && (
          <div className="kitchen stack">
            <Tabs tabs={(Object.keys(LABEL) as S[]).map((s) => [s, `${LABEL[s]} (${count(s)})`] as [S, string])} value={tab} onChange={setTab} />
            {!shown.length ? (
              <Empty>No {LABEL[tab].toLowerCase()} orders.</Empty>
            ) : (
              shown.map((o) => (
                <div key={o.id} className={`kcard ${o.status}`}>
                  <div className="row between"><span className="tok">{o.tokenCode}</span><span className="small muted">{o.orderNo}</span></div>
                  <div className="small muted">{o.pickupTime ? `Pickup ${when(o.pickupTime)}` : 'As soon as ready'} · placed {when(o.placedAt)}</div>
                  <div className="stack" style={{ margin: '10px 0' }}>
                    {o.items.map((i: any) => <div key={i.id} className="qtybig">{i.quantity} × {i.nameSnapshot}</div>)}
                    {o.notes && <div className="notice">Note: {o.notes}</div>}
                  </div>
                  {NEXT[o.status as S] ? (
                    <button className="btn" disabled={busy === o.id} onClick={() => go(o)}>{NEXT[o.status as S]![1]}</button>
                  ) : (
                    <StatusBadge s="READY" />
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {section === 'ready' && (
          <div className="card stack">
            <h2>Ready for Collection ({ready.length})</h2>
            {!ready.length ? (
              <Empty>No orders waiting for collection.</Empty>
            ) : (
              ready.map((o) => (
                <div className="line" key={o.id}>
                  <div>
                    <b>{o.tokenCode}</b> <span className="small muted">{o.orderNo}</span>
                    <div className="small">{o.items.map((i: any) => `${i.quantity} × ${i.nameSnapshot}`).join(', ')}</div>
                  </div>
                  <div className="row">
                    <StatusBadge s={o.payment.status} />
                    <button className="btn sm" onClick={() => { setToken(o.tokenCode); setSection('verify'); call('verify', o.tokenCode); }}>
                      Verify
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {section === 'verify' && (
          <div className="card stack" style={{ maxWidth: 620 }}>
            <h2>Token Verification</h2>
            <form className="row" onSubmit={(e) => { e.preventDefault(); call('verify'); }}>
              <input
                autoFocus
                placeholder="Enter token, e.g. K7M2QX"
                aria-label="Token"
                value={token}
                onChange={(e) => setToken(e.target.value.toUpperCase())}
                maxLength={30}
                style={{ flex: 1, fontSize: '1.2rem', letterSpacing: '.15em' }}
              />
              <button className="btn" disabled={token.trim().length < 4}>Verify</button>
            </form>
            <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => setScan((s) => !s)}>
              {scan ? 'Close scanner' : 'Scan QR with camera'}
            </button>
            {scan && <Scanner onCode={(c) => { setScan(false); setToken(c.replace(/^AAAC:/, '')); call('verify', c); }} />}
            {res && <div className={`result ${kind}`} role="alert">{text}</div>}
            {res?.result === 'SUCCESS' && res.kind === 'verify' && res.details && (
              <div className="stack">
                <OrderLines o={res.details} />
                <div className="row">
                  <StatusBadge s={res.details.payment.status} />
                  <span className="small muted">{res.details.guestName ?? 'Customer'}</span>
                </div>
                <button className="btn red" onClick={() => call('confirm')}>Confirm collection</button>
              </div>
            )}
            {res?.kind === 'confirm' && res.result === 'SUCCESS' && (
              <div className="small muted">Order {res.order?.orderNo} handed over.</div>
            )}
          </div>
        )}

        {section === 'history' && (
          <div className="card stack">
            <h2>Collection History</h2>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Time</th><th>Token</th><th>Result</th><th>Staff</th></tr></thead>
                <tbody>
                  {hist.map((h) => (
                    <tr key={h.log.id}>
                      <td>{new Date(h.log.createdAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</td>
                      <td>{h.log.tokenInput}</td>
                      <td><span className={`badge ${h.log.result === 'SUCCESS' ? 'ok' : 'bad'}`}>{h.log.result.replace('_', ' ').toLowerCase()}</span></td>
                      <td>{h.staffName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}

/** Uses the browser's BarcodeDetector where available; manual entry always remains. */
function Scanner({ onCode }: { onCode: (c: string) => void }) {
  const ref = useRef<HTMLVideoElement>(null); const [msg, setMsg] = useState('Starting camera…');
  useEffect(() => {
    const BD = (window as any).BarcodeDetector; let stream: MediaStream | null = null; let stop = false;
    if (!BD) { setMsg('This browser cannot scan QR codes. Type the token instead.'); return; }
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); if (!ref.current) return; ref.current.srcObject = stream; await ref.current.play(); setMsg('Point the camera at the customer’s QR code.');
        const det = new BD({ formats: ['qr_code'] });
        const tick = async () => { if (stop || !ref.current) return; try { const r = await det.detect(ref.current); if (r[0]?.rawValue) { onCode(r[0].rawValue); return; } } catch { /* keep trying */ } setTimeout(tick, 300); };
        tick();
      } catch { setMsg('Camera is unavailable or permission was denied. Type the token instead.'); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, []); // eslint-disable-line
  return <div className="scanner stack"><video ref={ref} playsInline muted aria-label="QR scanner" /><div className="small muted">{msg}</div></div>;
}
