import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { db, pool, schema } from '../src/db/index.js';
import { resetDatabase, runSeed } from '../src/seed.js';
import { app, login, ids, food } from './helpers.js';

let G: Awaited<ReturnType<typeof ids>>;

beforeAll(async () => {
  await resetDatabase();
  await runSeed();
  G = await ids();
});

afterAll(async () => {
  await pool.end();
});

async function publishFood(canteenId: string, name: string, qty = 10) {
  const f = await food(canteenId, name);
  await db.update(schema.foodItems).set({ availableQty: qty }).where(eq(schema.foodItems.id, f.id));
  const mgr = await login('admin@aaacet.ac.in');
  const r = await mgr.post(`/api/food/${f.id}/publish`).send({ quantity: qty });
  if (r.status !== 200) throw new Error(`publish ${f.id} -> ${r.status}`);
  return f;
}

describe('guest orders and 24h tracking', () => {
  it('guest order returns slug and 6-character tokenCode', async () => {
    const f = await publishFood(G.oxford.id, 'Idli');
    const r = await request(app).post('/api/guest/orders').send({
      canteenId: G.oxford.id,
      items: [{ foodItemId: f.id, quantity: 1 }],
      paymentMethod: 'CASH',
      guestName: 'Guest Tester',
      guestPhone: '9876543210',
    });
    expect(r.status).toBe(201);
    expect(typeof r.body.slug).toBe('string');
    expect(r.body.slug.length).toBeGreaterThanOrEqual(8);
    expect(typeof r.body.orderNo).toBe('string');
    expect(typeof r.body.tokenCode).toBe('string');
    expect(r.body.tokenCode).toHaveLength(6);
  });

  it('tracking by order number plus matching phone returns the order; wrong phone returns 404', async () => {
    const f = await publishFood(G.oxford.id, 'Vada');
    const created = await request(app).post('/api/guest/orders').send({
      canteenId: G.oxford.id,
      items: [{ foodItemId: f.id, quantity: 1 }],
      paymentMethod: 'CASH',
      guestName: 'Phone Tester',
      guestPhone: '+91 9876501234',
    });
    expect(created.status).toBe(201);
    const { orderNo } = created.body;

    const ok = await request(app).get('/api/guest/track').query({ orderNo, phone: '9876501234' });
    expect(ok.status).toBe(200);
    expect(ok.body.orderNo).toBe(orderNo);

    const wrong = await request(app).get('/api/guest/track').query({ orderNo, phone: '9999999999' });
    expect(wrong.status).toBe(404);
  });

  it('slug works under 24 hours and expires after 24 hours for both slug and phone lookup', async () => {
    const f = await publishFood(G.oxford.id, 'Pongal');
    const created = await request(app).post('/api/guest/orders').send({
      canteenId: G.oxford.id,
      items: [{ foodItemId: f.id, quantity: 1 }],
      paymentMethod: 'CASH',
      guestName: 'Expiry Tester',
      guestPhone: '9123456789',
    });
    expect(created.status).toBe(201);
    const { slug, orderNo } = created.body;

    const freshSlug = await request(app).get(`/api/guest/track/${slug}`);
    expect(freshSlug.status).toBe(200);
    expect(freshSlug.body.orderNo).toBe(orderNo);

    // Move placed_at 25 hours into the past
    const oldDate = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await db.update(schema.orders).set({ placedAt: oldDate }).where(eq(schema.orders.orderNo, orderNo));

    const expiredSlug = await request(app).get(`/api/guest/track/${slug}`);
    expect(expiredSlug.status).toBe(404);

    const expiredPhone = await request(app).get('/api/guest/track').query({ orderNo, phone: '9123456789' });
    expect(expiredPhone.status).toBe(404);
  });

  it('pre-booking with CASH returns 400 PREBOOK_GPAY_ONLY; with UPI returns 201', async () => {
    const f = await publishFood(G.oxford.id, 'Coffee');
    const pickupTime = new Date(Date.now() + 30 * 60 * 1000).toISOString();

    const cashPrebook = await request(app).post('/api/guest/orders').send({
      canteenId: G.oxford.id,
      items: [{ foodItemId: f.id, quantity: 1 }],
      paymentMethod: 'CASH',
      guestName: 'Prebook Cash',
      guestPhone: '9000011111',
      pickupTime,
    });
    expect(cashPrebook.status).toBe(400);
    expect(cashPrebook.body.code).toBe('PREBOOK_GPAY_ONLY');

    const upiPrebook = await request(app).post('/api/guest/orders').send({
      canteenId: G.oxford.id,
      items: [{ foodItemId: f.id, quantity: 1 }],
      paymentMethod: 'UPI',
      guestName: 'Prebook UPI',
      guestPhone: '9000022222',
      pickupTime,
    });
    expect(upiPrebook.status).toBe(201);
    expect(upiPrebook.body.slug).toBeTruthy();
  });
});
