 import { useEffect, useState, type FormEvent, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, errMsg } from '../api';
import { homeFor, useAuth, useCollege } from '../state';
import { guestSessionId } from '../lib/guestSession';
import './auth.css';

const LOGO = '/assets/college/aaacet-logo.png';
const ROLE_LABEL: Record<string, string> = { student: 'Student', faculty: 'Faculty', staff: 'Staff' };
const ACCOUNT_TYPE: Record<string, string> = { student: 'STUDENT', faculty: 'FACULTY', staff: 'STAFF' };
const TABS: [string, string][] = [['student', 'Student'], ['faculty', 'Faculty'], ['staff', 'Staff']];
const OPTION_STYLE = { color: '#14265C', background: '#FFFFFF' };

function AuthShell({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="auth-split">
      <aside className="auth-left">
        <div className="auth-left-inner">
          <img className="auth-logo" src={LOGO} alt="AAA College of Engineering and Technology logo" />
          <p className="auth-caption">AAA College of Engineering and Technology</p>
          <p className="auth-tag">Smart canteen ordering</p>
        </div>
      </aside>
      <section className="auth-right">
        <div className="auth-card">
          <div className="auth-sheet">
            <div className="auth-title"><h1>{title}</h1><p>{subtitle}</p></div>
            {children}
          </div>
        </div>
      </section>
    </div>
  );
}

function Field({ icon, label, ...rest }: { icon: string; label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="auth-field">
      <span className="auth-ico" aria-hidden>{icon}</span>
      <input aria-label={label} placeholder={label} {...rest} />
    </label>
  );
}

function SelectField({ icon, label, children, ...rest }: { icon: string; label: string; children: ReactNode } & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <label className="auth-field">
      <span className="auth-ico" aria-hidden>{icon}</span>
      <select aria-label={label} {...rest}>{children}</select>
    </label>
  );
}

export function Login() {
  const { login } = useAuth();
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const role = sp.get('role') ?? 'student';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(''); setBusy(true);
    try {
      const me = await login(email, password);
      nav(homeFor(me));
    } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
  };

  return (
    <AuthShell key={role} title={`${ROLE_LABEL[role] ?? 'Student'} login`} subtitle="Sign in with your college email">
      <form className="auth-form" onSubmit={submit}>
        {err && <div className="auth-error" role="alert">{err}</div>}
        <Field icon="✉" label="Email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field icon="🔒" label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <button className="auth-btn" disabled={busy}>{busy ? 'Signing in…' : 'Log in'}</button>
        <p className="auth-foot">New here? <Link to={`/register?role=${role}`}>Create an account</Link></p>
      </form>
    </AuthShell>
  );
}

export function Register() {
  const { login } = useAuth();
  const { select } = useCollege();
  const nav = useNavigate();
  const [sp] = useSearchParams();

  const initialRole = sp.get('role');
  const [role, setRole] = useState(initialRole && TABS.some(([k]) => k === initialRole) ? initialRole : 'student');

  const [f, setF] = useState({ fullName: '', email: '', password: '', confirmPassword: '' });
  const [staffCanteen, setStaffCanteen] = useState('');
  const [college, setCollege] = useState<string | null>(null);
  const [canteens, setCanteens] = useState<any[]>([]);
  const [canteenMsg, setCanteenMsg] = useState('Loading canteens…');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');

  // Load the college, then its canteens. Falls back to the public canteen list if the college route fails.
  useEffect(() => {
    let alive = true;
    (async () => {
      let collegeId: string | null = null;
      let theme: any = undefined;
      try {
        const list = await api<any[]>('/colleges');
        if (Array.isArray(list) && list[0]) { collegeId = list[0].id; theme = list[0].theme; }
      } catch { /* try fallback below */ }

      if (!alive) return;
      if (collegeId) { setCollege(collegeId); select(collegeId, theme); }

      try {
        const cs = collegeId
          ? await api<any[]>(`/colleges/${collegeId}/canteens`)
          : await api<any[]>('/canteens');
        if (!alive) return;
        const rows = Array.isArray(cs) ? cs : [];
        setCanteens(rows);
        setCanteenMsg(rows.length ? 'Select canteen' : 'No canteens found');
      } catch {
        if (alive) setCanteenMsg('Could not load canteens. Is the backend running?');
      }
    })();
    return () => { alive = false; };
  }, [select]);

  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));

  const continueAsGuest = () => {
    try { guestSessionId(); } catch { /* storage blocked: still continue */ }
    window.location.assign('/canteens');
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (f.password !== f.confirmPassword) { setErr('Passwords do not match'); return; }
    if (role === 'staff' && !staffCanteen) { setErr('Select the canteen you work in'); return; }
    if (!college) { setErr('College is still loading. Please try again.'); return; }
    setBusy(true);
    try {
      const r = await api('/auth/register', {
        body: {
          accountType: ACCOUNT_TYPE[role],
          fullName: f.fullName,
          email: f.email,
          password: f.password,
          confirmPassword: f.confirmPassword,
          collegeId: college,
          canteenId: role === 'staff' ? staffCanteen : undefined,
        },
      });
      if (role === 'staff') { setDone(r.message); return; }
      const me = await login(f.email, f.password);
      nav(homeFor(me));
    } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
  };

  if (done) {
    return (
      <AuthShell title="Request sent" subtitle="Staff accounts need admin approval">
        <div className="auth-done">
          <p>{done}</p>
          <Link className="auth-btn" to="/login?role=staff">Go to login</Link>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell key={role} title="Create account" subtitle={`Register as ${ROLE_LABEL[role] ?? 'Student'}`}>
      <div className="auth-tabs" role="tablist">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={role === k}
            className={`auth-tab ${role === k ? 'on' : ''}`} onClick={() => setRole(k)}>
            {label}
          </button>
        ))}
      </div>

      <form className="auth-form" onSubmit={submit}>
        {err && <div className="auth-error" role="alert">{err}</div>}
        <Field icon="👤" label="Full name" required minLength={2} value={f.fullName} onChange={set('fullName')} />
        <Field icon="✉" label="College email (@aaacet.ac.in)" type="email" required value={f.email} onChange={set('email')} />

        {role === 'staff' && (
          <SelectField icon="🏫" label="Canteen" required value={staffCanteen} onChange={(e) => setStaffCanteen(e.target.value)}>
            <option value="" disabled style={OPTION_STYLE}>{canteenMsg}</option>
            {canteens.map((c) => <option key={c.id} value={c.id} style={OPTION_STYLE}>{c.name}</option>)}
          </SelectField>
        )}

        <Field icon="🔒" label="Password (8+ characters)" type="password" required minLength={8} autoComplete="new-password" value={f.password} onChange={set('password')} />
        <Field icon="🔒" label="Confirm password" type="password" required autoComplete="new-password" value={f.confirmPassword} onChange={set('confirmPassword')} />

        {role === 'staff' && (
          <p className="auth-note">Staff accounts are approved by the college admin before you can log in.</p>
        )}

        <button className="auth-btn" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>
        <div className="auth-or"><span>OR</span></div>
        <button type="button" className="auth-outline" onClick={continueAsGuest}>Continue as Guest</button>
        <p className="auth-foot">Already registered? <Link to={`/login?role=${role}`}>Log in</Link></p>
      </form>
    </AuthShell>
  );
}