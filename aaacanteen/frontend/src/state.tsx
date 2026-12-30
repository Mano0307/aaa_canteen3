import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api } from './api';

export type Role = 'SUPER_ADMIN' | 'COLLEGE_ADMIN' | 'STUDENT' | 'TEACHER' | 'GUEST' | 'FOOD_COUNTER' | 'CANTEEN_OPERATIONS' | 'KITCHEN' | 'COLLECTION';
export interface Me { id: string; fullName: string; email: string; collegeId: string | null; roles: Role[]; canteenPermissions: any[]; college?: any; theme?: any; assignedCanteenId?: string | null; phone?: string }

export const ROLE_LABELS: Record<Role, string> = {
  SUPER_ADMIN: 'Super Admin',
  COLLEGE_ADMIN: 'College Admin',
  STUDENT: 'Student',
  TEACHER: 'Faculty',
  GUEST: 'Guest',
  FOOD_COUNTER: 'Food Counter Staff / Cashier',
  CANTEEN_OPERATIONS: 'Canteen Operations Staff',
  KITCHEN: 'Canteen Operations Staff',
  COLLECTION: 'Canteen Operations Staff',
};
export const roleLabel = (role?: string | null) => (role ? ROLE_LABELS[role as Role] ?? role.replace(/_/g, ' ').toLowerCase() : '—');

// ───── theme: every colour comes from CSS variables so each college can restyle the app ─────
export function applyTheme(t?: any) {
  const r = document.documentElement.style;
  const m: Record<string, string> = { primary: '--primary', navy: '--navy', background: '--bg', surface: '--surface', accent: '--accent', gold: '--gold', text: '--text' };
  for (const [k, v] of Object.entries(m)) { if (t?.[k]) r.setProperty(v, t[k]); else r.removeProperty(v); }
}

export const cartKey = (userId?: string | null) => (userId ? `aaac_cart:${userId}` : 'aaac_cart:guest');
export const guestOrdersKey = (userId?: string | null) => (userId ? `aaac_guest_orders:${userId}` : 'aaac_guest_orders:guest');

export interface GuestSession {
  name: string;
  visitorType: string;
  canteenId?: string;
  canteenName?: string;
}
const GUEST_SESSION_KEY = 'aaac_guest_session';
export function getGuestSession(): GuestSession | null {
  try {
    const raw = sessionStorage.getItem(GUEST_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
export function setGuestSession(session: GuestSession) {
  sessionStorage.setItem(GUEST_SESSION_KEY, JSON.stringify(session));
}
export function clearGuestSession() {
  sessionStorage.removeItem(GUEST_SESSION_KEY);
}

// ───── auth ─────
interface AuthCtx { user: Me | null; loading: boolean; login(e: string, p: string): Promise<Me>; logout(): Promise<void>; refresh(): Promise<void> }
const Auth = createContext<AuthCtx>(null as any);
export const useAuth = () => useContext(Auth);
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Me | null>(null); const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => { try { const me = await api<Me>('/auth/me'); setUser(me); if (me.theme) applyTheme(me.theme); } catch { setUser(null); } finally { setLoading(false); } }, []);
  useEffect(() => { refresh(); }, [refresh]);
  const login = async (email: string, password: string) => { const me = await api<Me>('/auth/login', { body: { email, password } }); setUser(me); if (me.theme) applyTheme(me.theme); return me; };
  const logout = async () => {
    const uid = user?.id;
    await api('/auth/logout', { body: {} });
    localStorage.removeItem(cartKey(uid));
    localStorage.removeItem(guestOrdersKey(uid));
    setUser(null);
    applyTheme(undefined);
  };
  return <Auth.Provider value={{ user, loading, login, logout, refresh }}>{children}</Auth.Provider>;
}
export const hasRole = (u: Me | null, ...r: Role[]) => !!u && u.roles.some((x) => r.includes(x));
export function homeFor(u: Me): string {
  const r = u.roles;
  if (r.includes('SUPER_ADMIN')) return '/super'; if (r.includes('COLLEGE_ADMIN')) return '/admin';
  if (r.includes('FOOD_COUNTER')) return '/counter';
  if (r.includes('CANTEEN_OPERATIONS') || r.includes('KITCHEN') || r.includes('COLLECTION')) return '/operations';
  return '/home';
}

// ───── selected college (before login) ─────
interface CollegeCtx { collegeId: string | null; select(id: string, theme?: any): void }
const College = createContext<CollegeCtx>(null as any);
export const useCollege = () => useContext(College);
export function CollegeProvider({ children }: { children: ReactNode }) {
  const [collegeId, setId] = useState<string | null>(localStorage.getItem('aaac_college'));
  const { user } = useAuth();
  useEffect(() => { if (user?.collegeId) setId(user.collegeId); }, [user]);
  useEffect(() => { if (collegeId && !user) api(`/colleges/${collegeId}`).then((c) => applyTheme(c.theme)).catch(() => {}); }, [collegeId, user]);
  const select = (id: string, theme?: any) => { localStorage.setItem('aaac_college', id); setId(id); applyTheme(theme); };
  return <College.Provider value={{ collegeId, select }}>{children}</College.Provider>;
}

// ───── cart (one canteen at a time, so orders never mix canteens) ─────
export interface CartLine { foodItemId: string; name: string; price: number; imageUrl?: string | null; quantity: number }
interface CartState { canteenId: string | null; canteenName: string; lines: CartLine[] }
interface CartCtx extends CartState { add(canteen: { id: string; name: string }, l: Omit<CartLine, 'quantity'>): boolean; setQty(id: string, q: number): void; remove(id: string): void; clear(): void; count: number; subtotal: number }
const Cart = createContext<CartCtx>(null as any);
export const useCart = () => useContext(Cart);
export function CartProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const key = cartKey(user?.id);
  const readCart = (k: string): CartState => {
    try {
      return JSON.parse(localStorage.getItem(k) || '');
    } catch {
      return { canteenId: null, canteenName: '', lines: [] };
    }
  };
  const [s, setS] = useState<CartState>(() => readCart(key));
  useEffect(() => { setS(readCart(key)); }, [key]);
  useEffect(() => { localStorage.setItem(key, JSON.stringify(s)); }, [key, s]);
  const value = useMemo<CartCtx>(() => ({
    ...s,
    add: (c, l) => {
      if (s.canteenId && s.canteenId !== c.id && s.lines.length) { if (!confirm(`Your cart has items from ${s.canteenName}. Start a new cart for ${c.name}?`)) return false; }
      setS((p) => { const base = p.canteenId === c.id ? p : { canteenId: c.id, canteenName: c.name, lines: [] as CartLine[] };
        const ex = base.lines.find((x) => x.foodItemId === l.foodItemId);
        return { ...base, lines: ex ? base.lines.map((x) => (x === ex ? { ...x, quantity: Math.min(20, x.quantity + 1) } : x)) : [...base.lines, { ...l, quantity: 1 }] }; });
      return true;
    },
    setQty: (id, q) => setS((p) => ({ ...p, lines: q <= 0 ? p.lines.filter((x) => x.foodItemId !== id) : p.lines.map((x) => (x.foodItemId === id ? { ...x, quantity: Math.min(20, q) } : x)) })),
    remove: (id) => setS((p) => ({ ...p, lines: p.lines.filter((x) => x.foodItemId !== id) })),
    clear: () => setS({ canteenId: null, canteenName: '', lines: [] }),
    count: s.lines.reduce((a, l) => a + l.quantity, 0), subtotal: s.lines.reduce((a, l) => a + l.quantity * l.price, 0),
  }), [s]);
  return <Cart.Provider value={value}>{children}</Cart.Provider>;
}

// ───── toast ─────
const Toast = createContext<(m: string, kind?: 'ok' | 'err') => void>(() => {});
export const useToast = () => useContext(Toast);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<{ m: string; kind: string } | null>(null); const timer = useRef<number | undefined>(undefined);
  const show = useCallback((m: string, kind: 'ok' | 'err' = 'ok') => { setT({ m, kind }); clearTimeout(timer.current); timer.current = window.setTimeout(() => setT(null), 3500); }, []);
  return <Toast.Provider value={show}>{children}{t && <div className={`toast ${t.kind}`} role="status">{t.m}</div>}</Toast.Provider>;
}

// ───── live updates: websocket when connected, honest polling otherwise ─────
export function useLive(onEvent: () => void, enabled = true, pollMs = 10000) {
  const [live, setLive] = useState(false); const cb = useRef(onEvent); cb.current = onEvent;
  useEffect(() => {
    if (!enabled) return;
    const base = (import.meta.env.VITE_API_URL as string | undefined) || undefined;
    const sock: Socket = io(base, { withCredentials: true });
    sock.on('connect', () => setLive(true)); sock.on('disconnect', () => setLive(false)); sock.on('connect_error', () => setLive(false));
    sock.on('order:new', () => cb.current()); sock.on('order:update', () => cb.current()); sock.on('stock:update', () => cb.current());
    const poll = window.setInterval(() => { if (!sock.connected) cb.current(); }, pollMs);
    return () => { sock.close(); clearInterval(poll); };
  }, [enabled, pollMs]);
  return live;
}

export function useAsync<T>(fn: () => Promise<T>, deps: any[]) {
  const [data, setData] = useState<T | null>(null); const [error, setError] = useState(''); const [loading, setLoading] = useState(true);
  const run = useCallback(async () => { try { setData(await fn()); setError(''); } catch (e: any) { setError(e.message); } finally { setLoading(false); } }, deps); // eslint-disable-line
  useEffect(() => { setLoading(true); run(); }, [run]);
  return { data, error, loading, reload: run, setData };
}
