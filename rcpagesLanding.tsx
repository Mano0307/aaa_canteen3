[1mdiff --git "a/.\\aaacanteen\\frontend\\src\\pages\\Landing.tsx" "b/.\\frontend\\src\\pages\\Landing.tsx"[m
[1mindex 9122396..8e51e9f 100644[m
[1m--- "a/.\\aaacanteen\\frontend\\src\\pages\\Landing.tsx"[m
[1m+++ "b/.\\frontend\\src\\pages\\Landing.tsx"[m
[36m@@ -1,9 +1,14 @@[m
 import { useEffect, useState } from 'react';[m
[31m-import { Link } from 'react-router-dom';[m
[32m+[m[32mimport { Link, useNavigate } from 'react-router-dom';[m
 import { api, imgUrl } from '../api';[m
[31m-import { useCollege } from '../state';[m
[31m-import { AAACETLogo, CollegeBranding } from '../components/CollegeBranding';[m
[32m+[m[32mimport { useAuth, useCollege } from '../state';[m
 import { Empty } from '../components/ui';[m
[32m+[m[32mimport './landing.css';[m
[32m+[m[32mimport HomeAuthForm from '../components/HomeAuthForm';[m
[32m+[m
[32m+[m[32mconst LOGO = '/assets/college/aaacet-logo.png';[m
[32m+[m[32mconst DEFAULT_NAME = 'AAA College of Engineering and Technology';[m
[32m+[m[32mconst DEFAULT_ADDRESS = 'Kamarajar Educational Road, Amathur, Sivakasi – 626 005, Tamil Nadu.';[m
 [m
 export function CanteenList({ collegeId }: { collegeId: string }) {[m
   const [list, setList] = useState<any[] | null>(null);[m
[36m@@ -15,8 +20,10 @@[m [mexport function CanteenList({ collegeId }: { collegeId: string }) {[m
   return ([m
     <div className="grid g2">[m
       {list.map((c) => ([m
[31m-        <Link key={c.id} to={`/c/${c.id}`} className="pick" aria-label={`Explore menu, ${c.name}`}>[m
[31m-          <div className="ph">{c.imageUrl ? <img src={imgUrl(c.imageUrl)} alt="" loading="lazy" /> : c.name[0]}</div>[m
[32m+[m[32m        <Link key={c.id} to={`/c/${c.id}`} className="pick" aria-label={`Explore menu, ${c.name}`} >[m
[32m+[m[32m          <div className="ph">[m
[32m+[m[32m            {c.imageUrl ? <img src={imgUrl(c.imageUrl)} alt="" loading="lazy" /> : c.name[0]}[m
[32m+[m[32m          </div>[m
           <div>[m
             <h3>{c.name}</h3>[m
             <div className="small muted">{c.location}</div>[m
[36m@@ -34,118 +41,73 @@[m [mexport function CanteenList({ collegeId }: { collegeId: string }) {[m
 [m
 export function CanteensPage() {[m
   const { collegeId } = useCollege();[m
[31m-  const [college, setCollege] = useState<any>(null);[m
[31m-  useEffect(() => {[m
[31m-    if (collegeId) api(`/colleges/${collegeId}`).then(setCollege).catch(() => setCollege(null));[m
[31m-    else setCollege(null);[m
[31m-  }, [collegeId]);[m
[31m-[m
   return ([m
     <div className="page stack">[m
[31m-      {college && <CollegeBranding college={college} size="md" showAddress />}[m
       <h1>Choose your canteen</h1>[m
[31m-      {collegeId ? ([m
[31m-        <CanteenList collegeId={collegeId} />[m
[31m-      ) : ([m
[31m-        <div className="card center">[m
[31m-          <p>Select your college first.</p>[m
[31m-          <Link className="btn" to="/">Select college</Link>[m
[31m-        </div>[m
[31m-      )}[m
[32m+[m[32m      {collegeId ? <CanteenList collegeId={collegeId} /> : <Empty>Loading…</Empty>}[m
     </div>[m
   );[m
 }[m
 [m
 export default function Landing() {[m
   const { collegeId, select } = useCollege();[m
[32m+[m[32m  const { user, loading } = useAuth();[m
[32m+[m[32m  const navigate = useNavigate();[m
   const [colleges, setColleges] = useState<any[] | null>(null);[m
[31m-  const [query, setQuery] = useState('');[m
[31m-  const [open, setOpen] = useState(false);[m
 [m
   useEffect(() => {[m
     api('/colleges').then(setColleges).catch(() => setColleges([]));[m
   }, []);[m
 [m
[31m-  const current = colleges?.find((c) => c.id === collegeId);[m
[31m-  const filtered = (colleges ?? []).filter((c) => {[m
[31m-    const q = query.trim().toLowerCase();[m
[31m-    if (!q) return true;[m
[31m-    return c.name.toLowerCase().includes(q) || (c.code ?? '').toLowerCase().includes(q);[m
[31m-  });[m
[32m+[m[32m  // Logged-in users go straight to their dashboard.[m
[32m+[m[32m  useEffect(() => {[m
[32m+[m[32m    if (!loading && user) {[m
[32m+[m[32m      const roles = user.roles ?? [];[m
[32m+[m[32m      navigate([m
[32m+[m[32m        roles.includes('SUPER_ADMIN') ? '/super'[m
[32m+[m[32m          : roles.includes('COLLEGE_ADMIN') ? '/admin'[m
[32m+[m[32m          : '/home',[m
[32m+[m[32m        { replace: true },[m
[32m+[m[32m      );[m
[32m+[m[32m    }[m
[32m+[m[32m  }, [loading, user, navigate]);[m
 [m
[31m-  if (!current) {[m
[31m-    return ([m
[31m-      <div className="page college-select-page">[m
[31m-        <div className="card college-selector-card stack">[m
[31m-          <div className="center stack" style={{ gap: 6 }}>[m
[31m-            <h1 style={{ margin: 0, fontSize: 'clamp(1.5rem, 3vw, 2rem)' }}>Select your institution</h1>[m
[31m-            <p className="muted small" style={{ margin: 0 }}>[m
[31m-              Search and choose your college to browse campus canteens and order food.[m
[31m-            </p>[m
[31m-          </div>[m
[31m-          <div className="college-selector">[m
[31m-            <input[m
[31m-              type="search"[m
[31m-              aria-label="Select your institution"[m
[31m-              placeholder="Type college name or code (e.g. AAA)..."[m
[31m-              value={query}[m
[31m-              onFocus={() => setOpen(true)}[m
[31m-              onChange={(e) => {[m
[31m-                setQuery(e.target.value);[m
[31m-                setOpen(true);[m
[31m-              }}[m
[31m-            />[m
[31m-            {(open || query.trim().length > 0) && ([m
[31m-              <div className="college-selector__list" role="listbox" aria-label="Matching institutions">[m
[31m-                {!colleges ? ([m
[31m-                  <div className="small muted" style={{ padding: 12 }}>Loading institutions…</div>[m
[31m-                ) : !filtered.length ? ([m
[31m-                  <div className="small muted" style={{ padding: 12 }}>No matching institution found.</div>[m
[31m-                ) : ([m
[31m-                  filtered.map((c) => ([m
[31m-                    <button[m
[31m-                      type="button"[m
[31m-                      key={c.id}[m
[31m-                      role="option"[m
[31m-                      aria-selected={false}[m
[31m-                      className="college-selector__item"[m
[31m-                      onClick={() => {[m
[31m-                        select(c.id, c.theme);[m
[31m-                        setOpen(false);[m
[31m-                      }}[m
[31m-                    >[m
[31m-                      <AAACETLogo college={c} size="sm" />[m
[31m-                      <div className="college-selector__meta">[m
[31m-                        <b>{c.name} ({c.code})</b>[m
[31m-                        {c.emailDomain && <span className="small muted">@{c.emailDomain}</span>}[m
[31m-                      </div>[m
[31m-                    </button>[m
[31m-                  ))[m
[31m-                )}[m
[31m-              </div>[m
[31m-            )}[m
[31m-          </div>[m
[31m-        </div>[m
[31m-      </div>[m
[31m-    );[m
[31m-  }[m
[32m+[m[32m  // Select the college automatically so canteens are ready after login.[m
[32m+[m[32m  useEffect(() => {[m
[32m+[m[32m    if (!collegeId && colleges?.length) select(colleges[0].id, colleges[0].theme);[m
[32m+[m[32m  }, [collegeId, colleges, select]);[m
[32m+[m
[32m+[m[32m  if (loading || user) return <Empty>Loading…</Empty>;[m
[32m+[m
[32m+[m[32m  const college = colleges?.find((c) => c.id === collegeId) ?? colleges?.[0];[m
[32m+[m[32m  const name = college?.name ?? DEFAULT_NAME;[m
[32m+[m[32m  const address = college?.address ?? DEFAULT_ADDRESS;[m
 [m
   return ([m
[31m-    <div className="page stack">[m
[31m-      <div className="card soft row between">[m
[31m-        <CollegeBranding college={current} size="md" showAddress subtitle="Selected college" />[m
[31m-        <button[m
[31m-          className="btn sm ghost"[m
[31m-          onClick={() => {[m
[31m-            localStorage.removeItem('aaac_college');[m
[31m-            location.reload();[m
[31m-          }}[m
[31m-        >[m
[31m-          Change college[m
[31m-        </button>[m
[31m-      </div>[m
[31m-      <h2 style={{ margin: 0 }}>Choose your canteen</h2>[m
[31m-      <CanteenList collegeId={current.id} />[m
[32m+[m[32m    <div className="landing">[m
[32m+[m[32m      <aside className="landing-left" style={{ color: '#0b2247', textAlign: 'center' }}>[m
[32m+[m[32m        <img[m
[32m+[m[32m          className="landing-logo"[m
[32m+[m[32m          src={college?.logoUrl ? imgUrl(college.logoUrl) : LOGO}[m
[32m+[m[32m          alt={`${name} logo`}[m
[32m+[m[32m        />[m
[32m+[m[32m        <h2 style={{ margin: '12px 0 0', color: '#0b2247', fontFamily: 'Georgia, serif', fontWeight: 700, maxWidth: 360 }}>[m
[32m+[m[32m          {name}[m
[32m+[m[32m        </h2>[m
[32m+[m[32m        <p className="landing-tag" style={{ color: '#0b2247' }}>Smart canteen ordering</p>[m
[32m+[m[32m      </aside>[m
[32m+[m
[32m+[m[32m      <section className="landing-right">[m
[32m+[m[32m        <div style={{ marginBottom: '24px' }}>[m
[32m+[m[32m          <h1 className="landing-title" style={{ color: var(--primary), fontWeight: 700, margin: '0 0 .5em' }}>[m
[32m+[m[32m            {name}[m
[32m+[m[32m          </h1>[m
[32m+[m[32m          <p className="landing-address" style={{ margin: '0', color: var(--muted), fontSize: '0.95rem' }}>[m
[32m+[m[32m            {address}[m
[32m+[m[32m          </p>[m
[32m+[m[32m        </div>[m
[32m+[m[32m        <HomeAuthForm />[m
[32m+[m[32m      </section>[m
     </div>[m
   );[m
[31m-}[m
[32m+[m[32m}[m
\ No newline at end of file[m
