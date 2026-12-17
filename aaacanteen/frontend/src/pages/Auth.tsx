import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, errMsg } from '../api';
import { homeFor, useAuth, useCollege } from '../state';
import { ErrorBox, Field } from '../components/ui';
import { CollegeBranding } from '../components/CollegeBranding';

export function Login() {
  const { login } = useAuth();
  const { collegeId } = useCollege();
  const nav = useNavigate();
  const [college, setCollege] = useState<any>(null);
  const [email, setEmail] = useState('');
  const [password, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (collegeId) api(`/colleges/${collegeId}`).then(setCollege).catch(() => setCollege(null));
    else setCollege(null);
  }, [collegeId]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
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
    <div className="page" style={{ maxWidth: 480 }}>
      <form className="card stack" onSubmit={submit}>
        <CollegeBranding college={college} size="md" showAddress />
        <hr className="soft-rule" />
        <h1 style={{ fontSize: '1.8rem', margin: 0 }}>Log in</h1>
        <ErrorBox msg={err} />
        <Field label="College email">
          <input type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Password">
          <input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPw(e.target.value)} />
        </Field>
        <button className="btn block" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
        <p className="small muted center">
          New here? <Link to="/register">Create a Student or Faculty account</Link>. You can also <Link to="/canteens">order as a guest</Link>.
        </p>
      </form>
    </div>
  );
}

const PUBLIC_TYPES: ['STUDENT' | 'TEACHER', string][] = [
  ['STUDENT', 'Student'],
  ['TEACHER', 'Faculty'],
];

export function Register() {
  const { collegeId, select } = useCollege();
  const nav = useNavigate();
  const [colleges, setColleges] = useState<any[]>([]);
  const [depts, setDepts] = useState<any[]>([]);
  const [type, setType] = useState<'STUDENT' | 'TEACHER'>('STUDENT');
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);

  const set = (k: string) => (e: any) => setF((p: any) => ({ ...p, [k]: e.target.value }));

  useEffect(() => {
    api('/colleges')
      .then((list: any[]) => {
        setColleges(list);
        if (!collegeId && list.length === 1) select(list[0].id, list[0].theme);
      })
      .catch(() => {});
  }, []); // eslint-disable-line

  useEffect(() => {
    if (!collegeId) {
      setDepts([]);
      return;
    }
    api(`/colleges/${collegeId}/departments`).then(setDepts).catch(() => setDepts([]));
  }, [collegeId]);

  const selectedCollege = colleges.find((c) => c.id === collegeId) ?? null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const body: any = {
        accountType: type === 'TEACHER' ? 'FACULTY' : 'STUDENT',
        collegeId,
        fullName: f.fullName,
        email: f.email,
        phone: f.phone,
        password: f.password,
        confirmPassword: f.confirmPassword,
        departmentId: f.departmentId || undefined,
      };
      if (type === 'STUDENT') {
        Object.assign(body, {
          registerNo: f.registerNo,
          yearOfStudy: Number(f.yearOfStudy),
        });
      } else {
        Object.assign(body, {
          designation: f.designation || undefined,
        });
      }
      const r = await api('/auth/register', { body });
      setDone(r.message);
    } catch (x) {
      setErr(errMsg(x));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <div className="page" style={{ maxWidth: 520 }}>
        <div className="card center stack">
          <CollegeBranding college={selectedCollege} size="md" showAddress />
          <h1>{type === 'TEACHER' ? 'Faculty Registration Complete' : 'Student Registration Complete'}</h1>
          <p>{done}</p>
          <button className="btn" onClick={() => nav('/login')}>Go to login</button>
        </div>
      </div>
    );
  }

  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <form className="card stack" onSubmit={submit}>
        <CollegeBranding college={selectedCollege} size="md" showAddress />
        <hr className="soft-rule" />
        <h1 style={{ fontSize: '1.8rem', margin: 0 }}>
          {type === 'TEACHER' ? 'Faculty Registration' : 'Student Registration'}
        </h1>
        <div className="tabs" role="tablist" aria-label="Account role">
          {PUBLIC_TYPES.map(([k, l]) => (
            <button
              type="button"
              role="tab"
              aria-selected={type === k}
              key={k}
              className={`tab ${type === k ? 'on' : ''}`}
              onClick={() => setType(k)}
            >
              {l}
            </button>
          ))}
        </div>
        {type === 'TEACHER' && (
          <div className="notice">
            Faculty accounts are activated immediately after registration using your official college email.
          </div>
        )}
        <ErrorBox msg={err} />
        <div className="form-grid">
          <Field label="College">
            <select
              required
              value={collegeId ?? ''}
              onChange={(e) => {
                const c = colleges.find((x) => x.id === e.target.value);
                if (c) select(c.id, c.theme);
              }}
            >
              <option value="">Select college</option>
              {colleges.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Full name">
            <input required value={f.fullName ?? ''} onChange={set('fullName')} />
          </Field>
          <Field label="College email">
            <input type="email" required value={f.email ?? ''} onChange={set('email')} />
          </Field>
          <Field label="Phone number">
            <input type="tel" required value={f.phone ?? ''} onChange={set('phone')} />
          </Field>
          <Field label="Department">
            <select required value={f.departmentId ?? ''} onChange={set('departmentId')}>
              <option value="">Select department</option>
              {depts.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </Field>
          {type === 'STUDENT' ? (
            <>
              <Field label="Register number">
                <input required value={f.registerNo ?? ''} onChange={set('registerNo')} />
              </Field>
              <Field label="Year of study">
                <select required value={f.yearOfStudy ?? ''} onChange={set('yearOfStudy')}>
                  <option value="">Select</option>
                  {[1, 2, 3, 4].map((y) => (
                    <option key={y} value={y}>Year {y}</option>
                  ))}
                </select>
              </Field>
            </>
          ) : (
            <>
              <Field label="Designation (optional)">
                <input placeholder="e.g. Assistant Professor" value={f.designation ?? ''} onChange={set('designation')} />
              </Field>
            </>
          )}
          <Field label="Password (8+ characters, letters and a digit)">
            <input type="password" required minLength={8} autoComplete="new-password" value={f.password ?? ''} onChange={set('password')} />
          </Field>
          <Field label="Confirm password">
            <input type="password" required autoComplete="new-password" value={f.confirmPassword ?? ''} onChange={set('confirmPassword')} />
          </Field>
        </div>
        <button className="btn block" disabled={busy || !collegeId}>
          {busy ? 'Creating account…' : type === 'TEACHER' ? 'Register as Faculty' : 'Register as Student'}
        </button>
        <p className="small muted center">
          Already registered? <Link to="/login">Log in</Link>
        </p>
      </form>
    </div>
  );
}
