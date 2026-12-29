const SESSION_KEY = 'aaac_guest_session_id';
const ACTIVE_KEY = 'active_orders';
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export interface ActiveOrderEntry {
  slug: string;
  orderNo: string;
  savedAt: number;
  status?: string;
}

export function guestSessionId(): string {
  let id = localStorage.getItem(SESSION_KEY);
  if (!id) {
    id = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem(SESSION_KEY, id);
  }
  return id;
}

export function readActive(): ActiveOrderEntry[] {
  try {
    const raw = localStorage.getItem(ACTIVE_KEY);
    if (!raw) return [];
    const list: ActiveOrderEntry[] = JSON.parse(raw);
    const now = Date.now();
    const fresh = list.filter((e) => e && typeof e.slug === 'string' && now - Number(e.savedAt) <= TWENTY_FOUR_HOURS_MS);
    if (fresh.length !== list.length) {
      localStorage.setItem(ACTIVE_KEY, JSON.stringify(fresh));
    }
    return fresh;
  } catch {
    return [];
  }
}

export function saveActive(entry: ActiveOrderEntry): void {
  const fresh = readActive().filter((e) => e.slug !== entry.slug);
  const next = [{ ...entry, savedAt: entry.savedAt || Date.now() }, ...fresh].slice(0, 10);
  localStorage.setItem(ACTIVE_KEY, JSON.stringify(next));
}

export function dropActive(slug: string): void {
  const next = readActive().filter((e) => e.slug !== slug);
  localStorage.setItem(ACTIVE_KEY, JSON.stringify(next));
}
