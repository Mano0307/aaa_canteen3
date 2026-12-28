import { useEffect, useState, type FormEvent, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, errMsg } from '../api';
import { homeFor, useAuth, useCollege } from '../state';
import './auth.css';

const LOGO = '/assets/college/aaacet-logo.png';
const VISITOR_TYPES = ['Visitor', 'Parent', 'Alumni', 'Guest faculty', 'Vendor', 'Other'];
const ROLE_LABEL: Record<string, string> = { student: 'Student', faculty: 'Faculty', staff: 'Staff', guest: 'Guest' };
const ACCOUNT_TYPE: Record<string, string> = { student: 'STUDENT', faculty: 'FACULTY', staff: 'STAFF' };
const TABS: [string, string][] = [['student', 'Student'], ['faculty', 'Faculty'], ['staff', 'Staff']];

/** Split layout: logo and caption on the left, the card centred on the right. */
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
            <div className="auth-title">
              <h1>{title}</h1>
              <p>{subtitle}</p>
            </div>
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

/** Guest login: phone number and password. Lands on the same dashboard as a student. */
function GuestLoginForm() {
  const { refresh } = useAuth();
  const nav = useNavigate();
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const me = await api<any>('/auth/guest-login', { body: { phone, password } });
      await refresh();
      nav(homeFor(me));
    } catch (x) {
      setErr(errMsg(x));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Guest login" subtitle="Use the phone number and password you registered with">
      <form className="auth-form" onSubmit={submit}>
        {err && <div className="auth-error" role="alert">{err}</div>}
        <Field icon="📱" label="Phone number" type="tel" autoComplete="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} />
        <Field icon="🔒" label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <button className="auth-btn" disabled={busy}>{busy ? 'Logging in…' : 'Login as Guest'}</button>
        <p className="auth-foot">New guest? <Link to="/register?role=guest">Create a guest account</Link></p>
        <p className="auth-foot">Student, faculty or staff? <Link to="/login?role=student">Login with email</Link></p>
      </form>
    </AuthShell>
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

  if (role === 'guest') return <GuestLoginForm />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const me = await login(email, password);
      nav(homeFor(me));
    } catch (x) {
      setErr(errMsg(x));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell key={role} title={`${ROLE_LABEL[role] ?? 'Student'} login`} subtitle="Sign in with your email">
      <form className="auth-form" onSubmit={submit}>
        {err && <div className="auth-error" role="alert">{err}</div>}
        <Field icon="✉" label="Email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field icon="🔒" label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <button className="auth-btn" disabled={busy}>{busy ? 'Signing in…' : 'Log in'}</button>
        <p className="auth-foot">New here? <Link to={`/register?role=${role}`}>Create an account</Link></p>
        <p className="auth-foot">Visiting the canteen? <Link to="/login?role=guest">Login as Guest</Link></p>
      </form>
    </AuthShell>
  );
}

export function Register() {
  const { login, refresh } = useAuth();
  const { collegeId, select } = useCollege();
  const nav = useNavigate();
  const [sp] = useSearchParams();

  // Student / Faculty / Staff tabs. ?role=guest opens the guest form instead.
  const initialRole = sp.get('role');
  const [role, setRole] = useState(initialRole && TABS.some(([k]) => k === initialRole) ? initialRole : 'student');
  const [guestMode, setGuestMode] = useState(initialRole === 'guest');

  const [f, setF] = useState({ fullName: '', email: '', password: '', confirmPassword: '' });
  const [g, setG] = useState({ fullName: '', phone: '', visitorType: '', password: '', confirmPassword: '' });
  const [staffCanteen, setStaffCanteen] = useState('');
  const [canteens, setCanteens] = useState<any[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');

  // If the visitor opened this page directly, pick the college first.
  useEffect(() => {
    if (!collegeId) api('/colleges').then((l) => { if (l[0]) select(l[0].id, l[0].theme); }).catch(() => {});
  }, [collegeId, select]);

  // Canteens of the college, for the Staff dropdown.
  useEffect(() => {
    if (collegeId) api(`/colleges/${collegeId}/canteens`).then(setCanteens).catch(() => setCanteens([]));
  }, [collegeId]);

  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));
  const setGuest = (k: keyof typeof g) => (e: { target: { value: string } }) => setG((p) => ({ ...p, [k]: e.target.value }));

  const switchMode = (guest: boolean) => {
    setErr('');
    setGuestMode(guest);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (f.password !== f.confirmPassword) {
      setErr('Passwords do not match');
      return;
    }
    if (role === 'staff' && !staffCanteen) {
      setErr('Select the canteen you work in');
      return;
    }
    if (!collegeId) {
      setErr('College is still loading. Please try again.');
      return;
    }
    setBusy(true);
    try {
      const r = await api('/auth/register', {
        body: {
          accountType: ACCOUNT_TYPE[role],
          fullName: f.fullName,
          email: f.email,
          password: f.password,
          confirmPassword: f.confirmPassword,
          collegeId,
          canteenId: role === 'staff' ? staffCanteen : undefined,
        },
      });
      if (role === 'staff') {
        setDone(r.message);
        return;
      }
      const me = await login(f.email, f.password);
      nav(homeFor(me));
    } catch (x) {
      setErr(errMsg(x));
    } finally {
      setBusy(false);
    }
  };

  const submitGuest = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (g.password !== g.confirmPassword) {
      setErr('Passwords do not match');
      return;
    }
    if (!collegeId) {
      setErr('College is still loading. Please try again.');
      return;
    }
    setBusy(true);
    try {
      await api('/auth/register', {
        body: {
          accountType: 'GUEST',
          fullName: g.fullName,
          phone: g.phone,
          visitorType: g.visitorType,
          password: g.password,
          confirmPassword: g.confirmPassword,
          collegeId,
        },
      });
      const me = await api<any>('/auth/guest-login', { body: { phone: g.phone, password: g.password } });
      await refresh();
      nav(homeFor(me));
    } catch (x) {
      setErr(errMsg(x));
    } finally {
      setBusy(false);
    }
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

  // Guest form: no role tabs, only the guest fields.
  if (guestMode) {
    return (
      <AuthShell key="guest" title="Guest registration" subtitle="Register with your phone number">
        <form className="auth-form" onSubmit={submitGuest}>
          {err && <div className="auth-error" role="alert">{err}</div>}
          <Field icon="👤" label="Full name" required minLength={2} value={g.fullName} onChange={setGuest('fullName')} />
          <Field icon="📱" label="Phone number" type="tel" autoComplete="tel" required value={g.phone} onChange={setGuest('phone')} />
          <SelectField icon="🏷️" label="Visitor type" required value={g.visitorType} onChange={setGuest('visitorType')}>
            <option value="" disabled>Select visitor type</option>
            {VISITOR_TYPES.map((v) => <option key={v} value={v}>{v}</option>)}
          </SelectField>
          <Field icon="🔒" label="Create password" type="password" required minLength={8} autoComplete="new-password" value={g.password} onChange={setGuest('password')} />
          <Field icon="🔒" label="Confirm password" type="password" required autoComplete="new-password" value={g.confirmPassword} onChange={setGuest('confirmPassword')} />
          <button className="auth-btn" disabled={busy}>{busy ? 'Creating…' : 'Create Guest Account'}</button>
          <button type="button" className="auth-back" onClick={() => switchMode(false)}>
            ← Back to Student / Faculty / Staff
          </button>
          <p className="auth-foot">Already registered as a guest? <Link to="/login?role=guest">Login as Guest</Link></p>
        </form>
      </AuthShell>
    );
  }

  // College form: Student / Faculty / Staff tabs, with a Continue as Guest option.
  return (
    <AuthShell key={role} title="Create account" subtitle={`Register as ${ROLE_LABEL[role] ?? 'Student'}`}>
      <div className="auth-tabs" role="tablist">
        {TABS.map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={role === k}
            className={`auth-tab ${role === k ? 'on' : ''}`}
            onClick={() => setRole(k)}
          >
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
            <option value="" disabled>Select canteen</option>
            {canteens.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </SelectField>
        )}

        <Field icon="🔒" label="Password (8+ characters)" type="password" required minLength={8} autoComplete="new-password" value={f.password} onChange={set('password')} />
        <Field icon="🔒" label="Confirm password" type="password" required autoComplete="new-password" value={f.confirmPassword} onChange={set('confirmPassword')} />

        {role === 'staff' && (
          <p className="auth-note">Staff accounts are approved by the college admin before you can log in.</p>
        )}

        <button className="auth-btn" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>

        <div className="auth-or"><span>OR</span></div>
        <button type="button" className="auth-outline" onClick={() => switchMode(true)}>Continue as Guest</button>

        <p className="auth-foot">Already registered? <Link to={`/login?role=${role}`}>Log in</Link></p>
      </form>
    </AuthShell>
  );
}