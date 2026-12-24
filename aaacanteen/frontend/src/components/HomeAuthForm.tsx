import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { homeFor, useAuth, useCollege } from '../state';
import './HomeAuthForm.css';

type Mode = 'register' | 'login';
type AccountType = 'STUDENT' | 'FACULTY' | 'STAFF';

const TABS: { type: AccountType; label: string }[] = [
  { type: 'STUDENT', label: 'Student' },
  { type: 'FACULTY', label: 'Faculty' },
  { type: 'STAFF', label: 'Staff' },
];

export default function HomeAuthForm() {
  const { login } = useAuth();
  const { collegeId } = useCollege();
  const navigate = useNavigate();

  const [mode, setMode] = useState<Mode>('register');
  const [accountType, setAccountType] = useState<AccountType>('STUDENT');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [staffNote, setStaffNote] = useState('');
  const [busy, setBusy] = useState(false);

  const activeIndex = TABS.findIndex((t) => t.type === accountType);

  const switchMode = (next: Mode) => {
    setMode(next);
    setError('');
    setStaffNote('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setStaffNote('');

    if (mode === 'register') {
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
      setBusy(true);
      try {
        const res = await api<{ message?: string }>('/auth/register', {
          body: { accountType, fullName, email, password, confirmPassword, collegeId },
        });
        if (accountType === 'STAFF') {
          setStaffNote(
            `${res?.message ? `${res.message} ` : ''}Staff accounts are approved by the college admin before you can log in.`,
          );
        } else {
          const user = await login(email, password);
          navigate(homeFor(user), { replace: true });
        }
      } catch (err: any) {
        setError(err?.message || 'Could not create account.');
      } finally {
        setBusy(false);
      }
      return;
    }

    setBusy(true);
    try {
      const user = await login(email, password);
      navigate(homeFor(user), { replace: true });
    } catch (err: any) {
      setError(err?.message || 'Invalid email or password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="home-auth-card">
      {mode === 'register' ? (
        <form key="register" className="home-auth-form" onSubmit={handleSubmit}>
          <div className="home-auth-tabs" role="tablist" aria-label="Account type">
            <div
              className="home-auth-tab-pill"
              style={{ transform: `translateX(${activeIndex * 100}%)` }}
              aria-hidden="true"
            />
            {TABS.map((tab) => (
              <button
                key={tab.type}
                type="button"
                role="tab"
                aria-selected={accountType === tab.type}
                className={`home-auth-tab ${accountType === tab.type ? 'active' : ''}`}
                onClick={() => setAccountType(tab.type)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="home-auth-fields">
            <label className="home-auth-field">
              <span className="home-auth-icon" aria-hidden="true">👤</span>
              <input
                type="text"
                placeholder="Full name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
                autoComplete="name"
              />
            </label>

            <label className="home-auth-field">
              <span className="home-auth-icon" aria-hidden="true">✉</span>
              <input
                type="email"
                placeholder="College email (@aaacet.ac.in)"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoComplete="email"
              />
            </label>

            <label className="home-auth-field">
              <span className="home-auth-icon" aria-hidden="true">🔒</span>
              <input
                type="password"
                placeholder="Password (8+ characters)"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
                autoComplete="new-password"
              />
            </label>

            <label className="home-auth-field">
              <span className="home-auth-icon" aria-hidden="true">🔒</span>
              <input
                type="password"
                placeholder="Confirm password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                minLength={8}
                autoComplete="new-password"
              />
            </label>
          </div>

          {error && (
            <div className="home-auth-error" role="alert">
              {error}
            </div>
          )}

          {staffNote && (
            <div className="home-auth-note" role="status">
              {staffNote}
            </div>
          )}

          <button type="submit" className="home-auth-submit" disabled={busy}>
            {busy ? 'Creating account…' : 'Create account'}
          </button>

          <p className="home-auth-footer">
            Already registered?{' '}
            <button type="button" className="home-auth-link" onClick={() => switchMode('login')}>
              Log in
            </button>
          </p>
        </form>
      ) : (
        <form key="login" className="home-auth-form" onSubmit={handleSubmit}>
          <h2 className="home-auth-title">Log in</h2>

          <div className="home-auth-fields">
            <label className="home-auth-field">
              <span className="home-auth-icon" aria-hidden="true">✉</span>
              <input
                type="email"
                placeholder="College email (@aaacet.ac.in)"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoComplete="email"
              />
            </label>

            <label className="home-auth-field">
              <span className="home-auth-icon" aria-hidden="true">🔒</span>
              <input
                type="password"
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="current-password"
              />
            </label>
          </div>

          {error && (
            <div className="home-auth-error" role="alert">
              {error}
            </div>
          )}

          <button type="submit" className="home-auth-submit" disabled={busy}>
            {busy ? 'Logging in…' : 'Log in'}
          </button>

          <p className="home-auth-footer">
            New here?{' '}
            <button type="button" className="home-auth-link" onClick={() => switchMode('register')}>
              Create an account
            </button>
          </p>
        </form>
      )}
    </div>
  );
}
