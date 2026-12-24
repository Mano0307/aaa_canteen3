export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public body?: any) { super(message); }
}
const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? '';

export async function api<T = any>(path: string, opts: { method?: string; body?: any; query?: Record<string, any>; headers?: Record<string, string> } = {}): Promise<T> {
  const qs = opts.query ? '?' + new URLSearchParams(Object.entries(opts.query).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)])).toString() : '';
  const headers = opts.headers
    ? { ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...opts.headers }
    : opts.body !== undefined ? { 'Content-Type': 'application/json' } : undefined;
  const res = await fetch(`${BASE}/api${path}${qs}`, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'), credentials: 'include',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = data?.issues?.map((i: any) => `${i.path}: ${i.message}`).join('; ');
    throw new ApiError(res.status, detail || data?.error || 'Request failed', data?.code, data);
  }
  return data as T;
}
export async function upload(canteenId: string, file: File): Promise<string> {
  const fd = new FormData(); fd.append('image', file);
  const res = await fetch(`${BASE}/api/canteens/${canteenId}/uploads`, { method: 'POST', body: fd, credentials: 'include' });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error || 'Upload failed');
  return data.url;
}
export const imgUrl = (u?: string | null) => (u ? (u.startsWith('/uploads') ? BASE + u : u) : '');
export const rupees = (n: number | string) => `₹${Number(n).toFixed(Number(n) % 1 ? 2 : 0)}`;
export const when = (d?: string | null) => (d ? new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
