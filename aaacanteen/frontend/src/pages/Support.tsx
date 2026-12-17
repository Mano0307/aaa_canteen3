import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth, useCollege } from '../state';
import { CollegeBranding, resolveCollegeBranding } from '../components/CollegeBranding';

function useCurrentCollege() {
  const { user } = useAuth();
  const { collegeId } = useCollege();
  const [college, setCollege] = useState<any>(user?.college ?? null);

  useEffect(() => {
    if (user?.college) {
      setCollege(user.college);
      return;
    }
    if (collegeId) {
      api(`/colleges/${collegeId}`).then(setCollege).catch(() => setCollege(null));
    } else {
      setCollege(null);
    }
  }, [user, collegeId]);

  return college;
}

export function HelpPage() {
  return (
    <div className="page stack">
      <div className="card stack">
        <h1>Help &amp; Ordering Guide</h1>
        <p className="muted">
          AAACanteen lets Students, Faculty, and Guests browse campus canteen menus, pre-book or order food, and collect orders quickly with a one-time token.
        </p>
        <div className="grid g2">
          <div className="card soft stack">
            <h3>1. Select Your College &amp; Canteen</h3>
            <p className="small muted">Choose your college on the home page, then pick an open campus canteen such as Oxford Block Canteen or Cambridge Block Canteen.</p>
          </div>
          <div className="card soft stack">
            <h3>2. Add Items &amp; Checkout</h3>
            <p className="small muted">Add items to your cart from one canteen at a time, select an optional pickup time, and choose Cash at Counter or UPI.</p>
          </div>
          <div className="card soft stack">
            <h3>3. Track Live Status</h3>
            <p className="small muted">Registered Students and Faculty can track orders from My Orders. Guests can track using Order Number and Phone on Track Order.</p>
          </div>
          <div className="card soft stack">
            <h3>4. Collect with Token or QR</h3>
            <p className="small muted">Once your order is marked Ready for Pickup and payment is complete, show your 6-character token or QR code at the collection counter.</p>
          </div>
        </div>
        <div className="row">
          <Link to="/canteens" className="btn">Browse Menu</Link>
          <Link to="/track" className="btn ghost">Track an Order</Link>
          <Link to="/contact" className="btn ghost">Contact Us</Link>
        </div>
      </div>
    </div>
  );
}

export function ContactPage() {
  const college = useCurrentCollege();
  const info = resolveCollegeBranding(college);

  return (
    <div className="page stack" style={{ maxWidth: 820 }}>
      <div className="card stack">
        <h1>Contact Us</h1>
        <CollegeBranding college={college} size="lg" showAddress />
        <div className="grid g2">
          <div className="card soft stack">
            <h3>Campus Address</h3>
            <p className="muted" style={{ margin: 0 }}>{info.name}</p>
            {info.address && <p style={{ margin: 0 }}>{info.address}</p>}
          </div>
          <div className="card soft stack">
            <h3>Official Contact</h3>
            {info.email && (
              <div>
                <div className="small muted">Email</div>
                <a href={`mailto:${info.email}`}><b>{info.email}</b></a>
              </div>
            )}
            {info.phones.length > 0 && (
              <div>
                <div className="small muted">Phone</div>
                <div className="stack" style={{ gap: 4 }}>
                  {info.phones.map((p) => (
                    <div key={p}>
                      <a href={`tel:${p.replace(/[^+\d]/g, '')}`}><b>{p}</b></a>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
        <div className="row">
          <Link to="/canteens" className="btn">Explore Menu</Link>
          <Link to="/track" className="btn ghost">Track Order</Link>
        </div>
      </div>
    </div>
  );
}
