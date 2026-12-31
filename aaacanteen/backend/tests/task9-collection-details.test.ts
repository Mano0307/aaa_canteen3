import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { db, pool, schema } from '../src/db/index.js';
import { resetDatabase, runSeed } from '../src/seed.js';
import { app, login, ids, food, guest } from './helpers.js';

let G: Awaited<ReturnType<typeof ids>>;

beforeAll(async () => {
  await resetDatabase();
  await runSeed();
  G = await ids();
});

afterAll(async () => {
  await pool.end();
});

async function placeReadyPaidOrder(opts: { email?: string; quantity?: number } = {}) {
  const f = await food(G.oxford.id, 'Plain Dosa');
  await db.update(schema.foodItems).set({ availableQty: 50 }).where(eq(schema.foodItems.id, f.id));
  const agent = opts.email ? await login(opts.email) : request(app);
  const res = await agent.post('/api/orders').send({
    canteenId: G.oxford.id,
    items: [{ foodItemId: f.id, quantity: opts.quantity ?? 2 }],
    paymentMethod: 'CASH',
    ...(opts.email ? {} : { guest }),
  });
  expect(res.status).toBe(201);
  const order = res.body;

  const counter = await login('counter.oxford@aaacet.ac.in');
  const kitchen = await login('kitchen.oxford@aaacet.ac.in');
  expect((await counter.post(`/api/orders/${order.id}/payment`).send({ status: 'PAID' })).status).toBe(200);
  for (const s of ['ACCEPTED', 'PREPARING', 'READY']) {
    expect((await kitchen.post(`/api/orders/${order.id}/status`).send({ status: s })).status).toBe(200);
  }
  return order;
}

describe('Task 9: collection verification customerName and placedAt details', () => {
  it('returns Student fullName and placedAt without sensitive fields or plaintext token', async () => {
    const collector = await login('collect.oxford@aaacet.ac.in');
    const order = await placeReadyPaidOrder({ email: 'student@aaacet.ac.in', quantity: 2 });

    expect(order.customerName).toBe('Demo Student');

    const ver = await collector
      .post(`/api/canteens/${G.oxford.id}/collection/verify`)
      .send({ token: order.tokenCode });

    expect(ver.status).toBe(200);
    expect(ver.body.valid).toBe(true);
    expect(ver.body.result).toBe('SUCCESS');

    const details = ver.body.details;
    expect(details.customerName).toBe('Demo Student');
    expect(details.placedAt).toBe(order.placedAt);
    expect(Number.isNaN(Date.parse(details.placedAt))).toBe(false);

    // Existing order items, quantities, prices, total, and payment details remain intact
    expect(details.items).toHaveLength(1);
    expect(details.items[0].nameSnapshot).toBe('Plain Dosa');
    expect(details.items[0].quantity).toBe(2);
    expect(details.items[0].unitPrice).toBe(order.items[0].unitPrice);
    expect(details.items[0].lineTotal).toBe(order.items[0].lineTotal);
    expect(details.total).toBe(order.total);
    expect(details.payment.status).toBe('PAID');
    expect(details.payment.method).toBe('CASH');

    // Sensitive fields and plaintext token are not exposed
    expect(details.tokenCode).toBeUndefined();
    expect(details.qr).toBeUndefined();
    expect('guestPhone' in details).toBe(false);
    expect('email' in details).toBe(false);
    expect('phone' in details).toBe(false);
    expect('passwordHash' in details).toBe(false);
    expect('registerNo' in details).toBe(false);
    expect('employeeId' in details).toBe(false);
    expect(JSON.stringify(ver.body)).not.toContain('student@aaacet.ac.in');
    expect(JSON.stringify(ver.body)).not.toContain(order.tokenCode);
  });

  it('returns Faculty fullName and placedAt in collection verification details', async () => {
    const collector = await login('collect.oxford@aaacet.ac.in');
    const order = await placeReadyPaidOrder({ email: 'teacher@aaacet.ac.in', quantity: 1 });

    expect(order.customerName).toBe('Demo Faculty');

    const ver = await collector
      .post(`/api/canteens/${G.oxford.id}/collection/verify`)
      .send({ token: `AAAC:${order.tokenCode}` });

    expect(ver.status).toBe(200);
    expect(ver.body.valid).toBe(true);
    expect(ver.body.details.customerName).toBe('Demo Faculty');
    expect(ver.body.details.placedAt).toBe(order.placedAt);
    expect(ver.body.details.tokenCode).toBeUndefined();
    expect(ver.body.details.qr).toBeUndefined();
    expect('guestPhone' in ver.body.details).toBe(false);
    expect(JSON.stringify(ver.body)).not.toContain('teacher@aaacet.ac.in');
  });

  it('returns Guest guestName and placedAt without exposing guestPhone or plaintext token', async () => {
    const collector = await login('collect.oxford@aaacet.ac.in');
    const order = await placeReadyPaidOrder({ quantity: 1 });

    expect(order.customerName).toBe(guest.name);

    const ver = await collector
      .post(`/api/canteens/${G.oxford.id}/collection/verify`)
      .send({ token: order.tokenCode });

    expect(ver.status).toBe(200);
    expect(ver.body.valid).toBe(true);
    expect(ver.body.details.customerName).toBe(guest.name);
    expect(ver.body.details.placedAt).toBe(order.placedAt);
    expect(ver.body.details.items).toHaveLength(1);
    expect(ver.body.details.total).toBe(order.total);
    expect(ver.body.details.payment.status).toBe('PAID');

    expect(ver.body.details.tokenCode).toBeUndefined();
    expect(ver.body.details.qr).toBeUndefined();
    expect('guestPhone' in ver.body.details).toBe(false);
    expect(JSON.stringify(ver.body)).not.toContain(guest.phone);
    expect(JSON.stringify(ver.body)).not.toContain(order.tokenCode);
  });
});
