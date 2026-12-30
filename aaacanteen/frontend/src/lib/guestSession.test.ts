// @ts-ignore vitest types live in backend/node_modules
import { describe, it, expect, beforeEach } from 'vitest';
import { dropActive, readActive, saveActive } from './guestSession';

const store: Record<string, string> = {};

(globalThis as any).localStorage = {
  getItem: (k: string) => (k in store ? store[k] : null),
  setItem: (k: string, v: string) => { store[k] = String(v); },
  removeItem: (k: string) => { delete store[k]; },
  clear: () => { for (const k of Object.keys(store)) delete store[k]; },
};

describe('guestSession', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('readActive removes entries older than 24 hours', () => {
    const now = Date.now();
    const oldTime = now - 25 * 60 * 60 * 1000;
    localStorage.setItem('active_orders', JSON.stringify([
      { slug: 'fresh', orderNo: 'AAA-1', savedAt: now - 1000 },
      { slug: 'expired', orderNo: 'AAA-2', savedAt: oldTime },
    ]));
    const active = readActive();
    expect(active).toHaveLength(1);
    expect(active[0].slug).toBe('fresh');
  });

  it('saveActive keeps the newest 10', () => {
    const now = Date.now();
    for (let i = 1; i <= 12; i++) {
      saveActive({ slug: `s${i}`, orderNo: `AAA-${i}`, savedAt: now + i });
    }
    const active = readActive();
    expect(active).toHaveLength(10);
    expect(active[0].slug).toBe('s12');
    expect(active[9].slug).toBe('s3');
  });

  it('dropActive removes the slug', () => {
    saveActive({ slug: 'a', orderNo: 'AAA-1', savedAt: Date.now() });
    saveActive({ slug: 'b', orderNo: 'AAA-2', savedAt: Date.now() });
    dropActive('a');
    const active = readActive();
    expect(active.map((e) => e.slug)).toEqual(['b']);
  });
});
