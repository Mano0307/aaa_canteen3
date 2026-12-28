import { useEffect, useState, type FormEvent } from 'react';
import { api, errMsg, imgUrl } from '../api';
import { roleLabel, useAuth, useToast } from '../state';
import { AppShell } from '../components/Layouts';
import { resolveCollegeBranding } from '../components/CollegeBranding';
import '../components/dashboard.css';

const LOGO = '/assets/college/aaacet-logo.png';

export default function Profile() {
  const { user, refresh } = useAuth();
  const toast = useToast();
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (user) {
      setFullName(user.fullName ?? '');
      setPhone(user.phone ?? '');
    }
  }, [user]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/auth/me', { method: 'PUT', body: { fullName, phone } });
      await refresh();
      toast('Profile saved');
    } catch (x) {
      toast(errMsg(x), 'err');
    } finally {
      setBusy(false);
    }
  };

  const info = resolveCollegeBranding(user?.college);

  return (
    <AppShell title="Profile">
      <div className="profile-wrap">
        <form className="profile-card" onSubmit={save}>
          <div className="profile-college">
            <img src={user?.college?.logoUrl ? imgUrl(user.college.logoUrl) : LOGO} alt="" />
            <div>
              <b>{info.headerName}</b>
              <span>{user?.college?.address ?? ''}</span>
            </div>
          </div>

          <label className="profile-field">
            <span>Full name</span>
            <input value={fullName} onChange={(e) => setFullName(e.target.value)} minLength={2} maxLength={100} required />
          </label>

          <label className="profile-field">
            <span>Phone number</span>
            <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </label>

          <p className="profile-meta">
            Email: {user?.email} · Role: {(user?.roles ?? []).map((r: string) => roleLabel(r)).join(', ')}
          </p>

          <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
        </form>
      </div>
    </AppShell>
  );
}