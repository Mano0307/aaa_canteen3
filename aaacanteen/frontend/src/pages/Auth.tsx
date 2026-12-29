import { useEffect, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, errMsg } from '../api';
import { homeFor, setGuestSession, useAuth, useCollege } from '../state';
import './auth.css';

const LOGO = '/assets/college/aaacet-logo.png';
const ROLE_LABEL: Record<string, string> = { student: 'Student', faculty: 'Faculty', staff: 'Staff' };
const ACCOUNT_TYPE: Record<string, string> = { student: 'STUDENT', faculty: 'FACULTY', staff: 'STAFF' };
const VISITOR_TYPES = [
  'Student',
  'Parent / Guardian',
  'Admission Visitor',
  'Workshop Participant',
  'Symposium Participant',
  'Internship Student',
  'College Visitor',
  'Officer / Staff',
  'Accommodation Guest',
  'Other',
];

function AuthLayout({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="auth-split">
      <aside className="auth-left">
        <img className="auth-logo" src={LOGO} alt="AAA College of Engineering and Technology logo" />
        <h2 className="auth-college-name">AAA College of Engineering and Technology</h2>
        <p className="auth-tag">Smart canteen ordering</p>
      </aside>
      <section className="auth-right">
        <div className="auth-center">
          <div className="auth-sheet">
            <div className="auth-sheet-head">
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
    <AuthLayout key={role} title={`${ROLE_LABEL[role] ?? 'Student'} login`} subtitle="Sign in with your college email">
      <form className="auth-form" onSubmit={submit}>
        {err && <div className="auth-error" role="alert">{err}</div>}
        <Field icon="✉" label="College email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field icon="🔒" label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <button className="auth-btn" disabled={busy}>{busy ? 'Signing in…' : 'Log in'}</button>
        <p className="auth-foot">New here? <Link to={`/register?role=${role}`}>Create an account</Link></p>
      </form>
    </AuthLayout>
  );
}

export function Register() {
  const { login } = useAuth();
  const { collegeId, select } = useCollege();
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const [role, setRole] = useState(sp.get('role') ?? 'student');
  const [f, setF] = useState({ fullName: '', email: '', password: '', confirmPassword: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const [guestMode, setGuestMode] = useState(false);
  const [guestName, setGuestName] = useState('');
  const [visitorType, setVisitorType] = useState('');
  const [customVisitorType, setCustomVisitorType] = useState('');

  // If the visitor opened this page directly, pick the college first.
  useEffect(() => {
    if (!collegeId) api('/colleges').then((l) => { if (l[0]) select(l[0].id, l[0].theme); }).catch(() => {});
  }, [collegeId, select]);

  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (f.password !== f.confirmPassword) {
      setErr('Passwords do not match');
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
          accountType: ACCOUNT_TYPE[role], fullName: f.fullName, email: f.email,
          password: f.password, confirmPassword: f.confirmPassword, collegeId,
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

  const submitGuest = (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    const trimmedName = guestName.trim();
    const resolvedType = visitorType === 'Other' ? customVisitorType.trim() : visitorType;
    if (!trimmedName) {
      setErr('Please enter your full name.');
      return;
    }
    if (!resolvedType) {
      setErr('Please select your visitor type.');
      return;
    }
    setGuestSession({ name: trimmedName, visitorType: resolvedType });
    nav('/canteens');
  };

  if (done) {
    return (
      <AuthLayout title="Request sent" subtitle="Staff accounts need admin approval">
        <div className="auth-done">
          <p>{done}</p>
          <Link className="auth-btn" to="/login?role=staff">Go to login</Link>
        </div>
      </AuthLayout>
    );
  }

  if (guestMode) {
    return (
      <AuthLayout title="Continue as Guest" subtitle="Enter your details to continue without creating an account.">
        <form className="auth-form" onSubmit={submitGuest}>
          {err && <div className="auth-error" role="alert">{err}</div>}
          <Field
            icon="👤"
            label="Enter your full name"
            required
            value={guestName}
            onChange={(e) => setGuestName(e.target.value)}
          />
          <label className="auth-field">
            <span className="auth-ico" aria-hidden>🏷️</span>
            <select
              aria-label="Visitor Type"
              required
              value={visitorType}
              onChange={(e) => setVisitorType(e.target.value)}
              style={{ border: 0, background: 'transparent', boxShadow: 'none', minHeight: 46, padding: 0, width: '100%' }}
            >
              <option value="">Select visitor type</option>
              {VISITOR_TYPES.map((vt) => (
                <option key={vt} value={vt}>{vt}</option>
              ))}
            </select>
          </label>
          {visitorType === 'Other' && (
            <Field
              icon="✏️"
              label="Please specify your visitor type"
              required
              value={customVisitorType}
              onChange={(e) => setCustomVisitorType(e.target.value)}
            />
          )}
          <button type="submit" className="auth-btn">Continue</button>
          <button
            type="button"
            className="auth-guest-btn"
            onClick={() => { setErr(''); setGuestMode(false); }}
          >
            Back to Login / Register
          </button>
        </form>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Create account" subtitle={`Register as ${ROLE_LABEL[role] ?? 'Student'}`}>
      <div className="auth-tabs" role="tablist">
        {Object.entries(ROLE_LABEL).map(([k, label]) => (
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
        <Field icon="🔒" label="Password (8+ characters)" type="password" required minLength={8} autoComplete="new-password" value={f.password} onChange={set('password')} />
        <Field icon="🔒" label="Confirm password" type="password" required autoComplete="new-password" value={f.confirmPassword} onChange={set('confirmPassword')} />
        {role === 'staff' && <p className="auth-note">Staff accounts are approved by the college admin before you can log in.</p>}
        <button className="auth-btn" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>
        <div className="auth-or" aria-hidden="true"><span>OR</span></div>
        <button
          type="button"
          className="auth-guest-btn"
          onClick={() => { setErr(''); setGuestMode(true); }}
        >
          Continue as Guest
        </button>
        <p className="auth-foot">Already registered? <Link to={`/login?role=${role}`}>Log in</Link></p>
      </form>
    </AuthLayout>
  );
}
