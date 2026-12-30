import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { eq, and, desc } from 'drizzle-orm';
import { db, pool, schema } from '../src/db/index.js';
import { resetDatabase, runSeed } from '../src/seed.js';
import { app, login, ids, food, guest } from './helpers.js';
import {
  checkOrderStockAvailability,
  reserveOrderStock,
  commitOrderStock,
  releaseOrderStock,
} from '../src/services/stock.js';

let G: Awaited<ReturnType<typeof ids>>;
beforeAll(async () => { await resetDatabase(); await runSeed(); G = await ids(); });
afterAll(async () => { await pool.end(); });
const body = (canteenId: string, items: { foodItemId: string; quantity: number }[], extra: any = {}) => ({ canteenId, items, paymentMethod: 'CASH', guest, ...extra });
const qty = async (id: string) => (await db.select().from(schema.foodItems).where(eq(schema.foodItems.id, id)))[0].availableQty;
const setQty = async (id: string, n: number) => {
  await db.update(schema.foodItems).set({ availableQty: n }).where(eq(schema.foodItems.id, id));
  const mgr = await login('admin@aaacet.ac.in');
  const r = await mgr.post(`/api/food/${id}/publish`).send({ quantity: n });
  if (r.status !== 200) throw new Error(`publish ${id} -> ${r.status} ${JSON.stringify(r.body)}`);
};

describe('daily stock management', () => {
  it('computes closing = opening + received - used - wastage and keeps append-only history', async () => {
    const c = await login('counter.oxford@aaacet.ac.in'); const f = await food(G.oxford.id, 'Vada'); await setQty(f.id, 10);
    const r1 = await c.post(`/api/canteens/${G.oxford.id}/stock`).send({ foodItemId: f.id, received: 20, used: 5, wastage: 2, remarks: 'morning' });
    expect(r1.status).toBe(201); expect(Number(r1.body.openingStock)).toBe(10); expect(Number(r1.body.closingStock)).toBe(23); expect(await qty(f.id)).toBe(23);
    const r2 = await c.post(`/api/canteens/${G.oxford.id}/stock`).send({ foodItemId: f.id, received: 0, used: 3, wastage: 0 });
    expect(Number(r2.body.openingStock)).toBe(23); expect(Number(r2.body.closingStock)).toBe(20);
    const hist = (await c.get(`/api/canteens/${G.oxford.id}/stock/history?foodItemId=${f.id}`)).body;
    expect(hist.length).toBeGreaterThanOrEqual(3); expect(hist.some((h: any) => h.e.id === r1.body.id)).toBe(true); // first entry still there
    expect(hist[0].enteredBy).toBeTruthy();
    const tx = (await c.get(`/api/canteens/${G.oxford.id}/stock/transactions`)).body.filter((t: any) => t.foodItemId === f.id); expect(tx.map((t: any) => t.type)).toEqual(expect.arrayContaining(['RECEIVED', 'USED', 'WASTAGE']));
  });
  it('validates negative, used > available, wastage > available', async () => {
    const c = await login('counter.oxford@aaacet.ac.in'); const f = await food(G.oxford.id, 'Pongal'); await setQty(f.id, 5);
    const post = (b: any) => c.post(`/api/canteens/${G.oxford.id}/stock`).send({ foodItemId: f.id, ...b });
    expect((await post({ received: -1 })).status).toBe(400);
    const u = await post({ used: 6 }); expect(u.status).toBe(400); expect(u.body.code).toBe('USED_EXCEEDS_AVAILABLE');
    const w = await post({ wastage: 9 }); expect(w.status).toBe(400); expect(w.body.code).toBe('WASTAGE_EXCEEDS_AVAILABLE');
    expect((await post({ used: 3, wastage: 3 })).status).toBe(400); expect(await qty(f.id)).toBe(5); // nothing changed
    expect((await post({ received: 1.5 })).status).toBe(400); // whole numbers for food
  });
  it('dashboard reports low and out-of-stock items; low-stock raises a notification', async () => {
    const c = await login('counter.oxford@aaacet.ac.in'); const f = await food(G.oxford.id, 'Poori');
    await c.post(`/api/canteens/${G.oxford.id}/stock`).send({ foodItemId: f.id, used: (await qty(f.id)) - 3, minThreshold: 5 });
    const g = await food(G.oxford.id, 'Tea'); await c.post(`/api/canteens/${G.oxford.id}/stock`).send({ foodItemId: g.id, used: await qty(g.id) });
    const d = (await c.get(`/api/canteens/${G.oxford.id}/stock/dashboard`)).body;
    expect(d.lowStock.find((x: any) => x.name === 'Poori').state).toBe('LOW'); expect(d.lowStock.find((x: any) => x.name === 'Tea').state).toBe('OUT');
    const n = (await (await login('admin@aaacet.ac.in')).get('/api/notifications')).body; expect(n.some((x: any) => x.kind === 'LOW_STOCK' && /Poori/.test(x.title))).toBe(true);
    expect(n.some((x: any) => x.kind === 'OUT_OF_STOCK' && /Tea/.test(x.title))).toBe(true);
  });
  it('supports ingredient stock with decimals', async () => {
    const c = await login('counter.cambridge@aaacet.ac.in');
    const ing = (await c.post(`/api/canteens/${G.cambridge.id}/ingredients`).send({ name: 'Rice', unit: 'kg', minThreshold: 5 })).body;
    const e = await c.post(`/api/canteens/${G.cambridge.id}/stock`).send({ ingredientId: ing.id, received: 25.5, used: 10.25, wastage: 0.25 }); expect(e.status).toBe(201); expect(Number(e.body.closingStock)).toBe(15);
  });
});

describe('atomic stock reservation (no overselling)', () => {
  it('10 simultaneous orders for the last unit → exactly one succeeds', async () => {
    const f = await food(G.cambridge.id, 'Buttermilk'); await setQty(f.id, 1);
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => request(app).post('/api/orders').send(body(G.cambridge.id, [{ foodItemId: f.id, quantity: 1 }], { guest: { name: `Guest ${i}`, phone: `90000000${10 + i}` } }))));
    const ok = results.filter((r) => r.status === 201), fail = results.filter((r) => r.status === 409);
    expect(ok).toHaveLength(1); expect(fail).toHaveLength(9); expect(fail[0].body.code).toBe('INSUFFICIENT_STOCK'); expect(await qty(f.id)).toBe(0);
    const n = await db.select().from(schema.orderItems).where(eq(schema.orderItems.foodItemId, f.id)); expect(n).toHaveLength(1);
  });
  it('30 concurrent orders against stock of 7 (qty 1-2 each) never oversell', async () => {
    const f = await food(G.cambridge.id, 'Lemon Rice'); await setQty(f.id, 7);
    const rs = await Promise.all(Array.from({ length: 30 }, (_, i) => request(app).post('/api/orders').send(body(G.cambridge.id, [{ foodItemId: f.id, quantity: (i % 2) + 1 }], { guest: { name: `G${i}`, phone: `91000000${10 + i}` } }))));
    const sold = rs.filter((r) => r.status === 201).reduce((a, r) => a + r.body.items[0].quantity, 0);
    expect(sold).toBeLessThanOrEqual(7); expect(await qty(f.id)).toBe(7 - sold); expect(await qty(f.id)).toBeGreaterThanOrEqual(0);
  });
  it('multi-item order is all-or-nothing: failure releases earlier reservations', async () => {
    const a = await food(G.oxford.id, 'Idli'), b = await food(G.oxford.id, 'Coffee'); await setQty(a.id, 10); await setQty(b.id, 1);
    const before = await db.select().from(schema.orders);
    const r = await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: a.id, quantity: 2 }, { foodItemId: b.id, quantity: 2 }]));
    expect(r.status).toBe(409); expect(await qty(a.id)).toBe(10); expect(await qty(b.id)).toBe(1); expect((await db.select().from(schema.orders)).length).toBe(before.length);
  });
  it('rejects sold-out, unpublished, wrong-canteen items and bad quantities', async () => {
    const f = await food(G.oxford.id, 'Onion Dosa'); const other = await food(G.cambridge.id, 'Veg Meals');
    expect((await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: other.id, quantity: 1 }]))).status).toBe(409); // Cambridge item via Oxford
    await db.update(schema.foodItems).set({ isSoldOut: true }).where(eq(schema.foodItems.id, f.id));
    expect((await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 1 }]))).status).toBe(409);
    await db.update(schema.foodItems).set({ isSoldOut: false, isPublished: false }).where(eq(schema.foodItems.id, f.id));
    expect((await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 1 }]))).status).toBe(409);
    for (const quantity of [0, -1, 1.5, 99]) expect((await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: f.id, quantity }]))).status).toBe(400);
  });
  it('cancelling returns stock and voids the token; collected orders cannot be cancelled', async () => {
    const f = await food(G.oxford.id, 'Masala Dosa'); await setQty(f.id, 10);
    const o = (await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 3 }]))).body; expect(await qty(f.id)).toBe(7);
    const c = await request(app).post(`/api/orders/${o.id}/cancel`).query({ phone: guest.phone }); expect(c.status).toBe(200); expect(c.body.status).toBe('CANCELLED'); expect(await qty(f.id)).toBe(10);
    expect((await request(app).post(`/api/orders/${o.id}/cancel`).query({ phone: guest.phone })).status).toBeGreaterThanOrEqual(400); expect(await qty(f.id)).toBe(10); // no double restore
    const k = await login('counter.oxford@aaacet.ac.in'); const v = await k.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: o.tokenCode }); expect(v.body.result).toBe('INVALID_TOKEN');
  });
  it('prices come from the server, not the client', async () => {
    const f = await food(G.oxford.id, 'Chapati'); await setQty(f.id, 10);
    const r = await request(app).post('/api/orders').send({ ...body(G.oxford.id, [{ foodItemId: f.id, quantity: 2 }]), total: 1, items: [{ foodItemId: f.id, quantity: 2, price: 0.01 }] });
    expect(r.status).toBe(201); expect(r.body.total).toBe('50.00'); expect(r.body.items[0].unitPrice).toBe('25.00');
  });
});

describe('order lifecycle, token verification and one-time collection', () => {
  let order: any; let item: any;
  const kitchen = () => login('kitchen.oxford@aaacet.ac.in'); const counter = () => login('counter.oxford@aaacet.ac.in'); const collector = () => login('counter.oxford@aaacet.ac.in');
  it('guest places an order and gets order no, token, QR, PENDING payment', async () => {
    item = await food(G.oxford.id, 'Plain Dosa'); await setQty(item.id, 50);
    const r = await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: item.id, quantity: 2 }]));
    expect(r.status).toBe(201); order = r.body; expect(order.orderNo).toMatch(/^AAA-\d{6}-\d+$/); expect(order.tokenCode).toMatch(/^[A-Z2-9]{6}$/); expect(order.qr).toMatch(/^data:image\/png;base64,/);
    expect(order.status).toBe('PLACED'); expect(order.payment.status).toBe('PENDING'); expect(order.canteenName).toBe('Oxford Block Canteen'); expect(order.type).toBe('GUEST');
  });
  it('guest can track only with matching phone; others cannot read the order', async () => {
    expect((await request(app).get('/api/orders/track').query({ orderNo: order.orderNo, phone: guest.phone })).status).toBe(200);
    expect((await request(app).get('/api/orders/track').query({ orderNo: order.orderNo, phone: '9999999999' })).status).toBe(404);
    expect((await request(app).get(`/api/orders/${order.id}`)).status).toBe(403);
    expect((await (await login('student@aaacet.ac.in')).get(`/api/orders/${order.id}`)).status).toBe(403);
    expect((await (await login('counter.cambridge@aaacet.ac.in')).get(`/api/orders/${order.id}`)).status).toBe(403);
  });
  it('kitchen must follow the status sequence; counter sees updates', async () => {
    const k = await kitchen();
    expect((await k.post(`/api/orders/${order.id}/status`).send({ status: 'READY' })).status).toBe(409); // cannot skip
    expect((await k.post(`/api/orders/${order.id}/status`).send({ status: 'ACCEPTED' })).body.status).toBe('ACCEPTED');
    expect((await k.post(`/api/orders/${order.id}/status`).send({ status: 'ACCEPTED' })).status).toBe(409);
    expect((await k.post(`/api/orders/${order.id}/status`).send({ status: 'PREPARING' })).body.status).toBe('PREPARING');
    expect((await (await counter()).get(`/api/canteens/${G.oxford.id}/orders?status=PREPARING`)).body.map((o: any) => o.id)).toContain(order.id);
    expect((await (await login('kitchen.cambridge@aaacet.ac.in')).post(`/api/orders/${order.id}/status`).send({ status: 'READY' })).status).toBe(403);
    expect((await k.post(`/api/orders/${order.id}/status`).send({ status: 'READY' })).body.status).toBe('READY');
  });
  it('NOT collectible before payment: PAYMENT_PENDING, token stays active', async () => {
    const c = await collector(); const r = await c.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: order.tokenCode });
    expect(r.status).toBe(422); expect(r.body.result).toBe('PAYMENT_PENDING'); expect(r.body.collected).toBe(false);
    expect((await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, order.id)))[0].status).toBe('ACTIVE');
  });
  it('cashier records cash payment (stored in DB with recorder); students cannot', async () => {
    expect((await (await login('student@aaacet.ac.in')).post(`/api/orders/${order.id}/payment`).send({ status: 'PAID' })).status).toBe(403);
    expect((await (await login('counter.cambridge@aaacet.ac.in')).post(`/api/orders/${order.id}/payment`).send({ status: 'PAID' })).status).toBe(403);
    const r = await (await counter()).post(`/api/orders/${order.id}/payment`).send({ status: 'PAID' }); expect(r.status).toBe(200); expect(r.body.payment.status).toBe('PAID');
    const [p] = await db.select().from(schema.payments).where(eq(schema.payments.orderId, order.id)); expect(p.recordedById).toBeTruthy(); expect(p.paidAt).toBeTruthy(); expect(p.isDemo).toBe(false);
    expect((await (await counter()).post(`/api/orders/${order.id}/payment`).send({ status: 'FAILED' })).status).toBe(409); // final
  });
  it('unauthorised staff (kitchen, anon, student) are rejected WITHOUT consuming the token', async () => {
    for (const who of [await kitchen(), await login('student@aaacet.ac.in')]) { const r = await who.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: order.tokenCode }); expect(r.status).toBe(403); }
    expect((await request(app).post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: order.tokenCode })).status).toBe(401);
    expect((await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, order.id)))[0].status).toBe('ACTIVE');
    const logs = await db.select().from(schema.collectionLogs).where(eq(schema.collectionLogs.result, 'UNAUTHORISED')); expect(logs.length).toBeGreaterThanOrEqual(2);
  });
  it('wrong canteen staff cannot collect another canteen\'s token; invalid token is reported', async () => {
    const cam = await login('counter.cambridge@aaacet.ac.in');
    expect((await cam.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: order.tokenCode })).status).toBe(403); // not their canteen
    const r = await cam.post(`/api/canteens/${G.cambridge.id}/collection/confirm`).send({ token: order.tokenCode }); expect(r.status).toBe(422); expect(r.body.result).toBe('WRONG_CANTEEN'); expect(r.body.order).toBeUndefined();
    const bad = await (await collector()).post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: 'ZZZZZZ' }); expect(bad.body.result).toBe('INVALID_TOKEN');
    expect((await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, order.id)))[0].status).toBe('ACTIVE');
  });
  it('verify is read-only; QR-format and lowercase manual input both work', async () => {
    const c = await collector(); const v = await c.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: order.tokenCode.toLowerCase() });
    expect(v.status).toBe(200); expect(v.body.valid).toBe(true); expect(v.body.details.items[0].nameSnapshot).toBe('Plain Dosa'); expect(v.body.details.tokenCode).toBeUndefined();
    expect((await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, order.id)))[0].status).toBe('ACTIVE');
  });
  it('5 simultaneous confirmations → exactly one wins; collector + time stored; rest ALREADY_COLLECTED', async () => {
    const c = await collector();
    const rs = await Promise.all(Array.from({ length: 5 }, () => c.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: `AAAC:${order.tokenCode}` })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1); const losers = rs.filter((r) => r.status === 422); expect(losers).toHaveLength(4); expect(losers.every((r) => r.body.result === 'ALREADY_COLLECTED')).toBe(true);
    const [t] = await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, order.id)); expect(t.status).toBe('COLLECTED'); expect(t.collectedById).toBeTruthy(); expect(t.collectedAt).toBeTruthy();
    expect((await db.select().from(schema.orders).where(eq(schema.orders.id, order.id)))[0].status).toBe('COLLECTED');
    const second = await (await counter()).post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: order.tokenCode }); expect(second.body.result).toBe('ALREADY_COLLECTED');
    const ok = (await db.select().from(schema.collectionLogs).where(and(eq(schema.collectionLogs.orderId, order.id), eq(schema.collectionLogs.result, 'SUCCESS')))); expect(ok).toHaveLength(1);
    const hist = (await (await collector()).get(`/api/canteens/${G.oxford.id}/collection/history`)).body; expect(hist.length).toBeGreaterThan(3);
  });
  it('registered student: prebook, history, feedback only after collection; cannot cancel after acceptance', async () => {
    const s = await login('student@aaacet.ac.in'); const pick = new Date(Date.now() + 3600e3).toISOString();
    const o = (await s.post('/api/orders').send({ canteenId: G.oxford.id, items: [{ foodItemId: item.id, quantity: 1 }], paymentMethod: 'UPI', pickupTime: pick })).body;
    expect(o.type).toBe('PREBOOK'); expect(o.payment.method).toBe('UPI');
    expect((await s.get('/api/orders/mine')).body.map((x: any) => x.id)).toContain(o.id);
    expect((await s.post(`/api/orders/${o.id}/feedback`).send({ rating: 5 })).status).toBe(409);
    const demo = await s.post(`/api/orders/${o.id}/demo-pay`).send({}); expect(demo.body.demo).toBe(true); expect(demo.body.order.payment.isDemo).toBe(true); expect(demo.body.order.payment.label).toMatch(/DEMO/);
    await (await kitchen()).post(`/api/orders/${o.id}/status`).send({ status: 'ACCEPTED' });
    expect((await s.post(`/api/orders/${o.id}/cancel`).send({})).status).toBe(403);
    expect((await request(app).post('/api/orders').send({ canteenId: G.oxford.id, items: [{ foodItemId: item.id, quantity: 1 }], paymentMethod: 'CASH', pickupTime: new Date(Date.now() - 3600e3).toISOString() })).status).toBe(400);
  });
  it('cashier walk-in order: billing, recorded payment, then through kitchen to collection', async () => {
    const c = await counter(); const f = await food(G.oxford.id, 'Tea'); await setQty(f.id, 20);
    const r = await c.post(`/api/canteens/${G.oxford.id}/counter-orders`).send({ items: [{ foodItemId: f.id, quantity: 4 }], paymentMethod: 'CASH', recordPaid: true }); expect(r.status).toBe(201);
    expect(r.body.type).toBe('WALKIN'); expect(r.body.total).toBe('40.00'); expect(r.body.payment.status).toBe('PAID');
    const k = await kitchen(); for (const s of ['ACCEPTED', 'PREPARING', 'READY']) await k.post(`/api/orders/${r.body.id}/status`).send({ status: s });
    expect((await c.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: r.body.tokenCode })).body.collected).toBe(true); // cashier is authorised to collect
    expect((await (await login('kitchen.oxford@aaacet.ac.in')).post(`/api/canteens/${G.oxford.id}/counter-orders`).send({ items: [{ foodItemId: f.id, quantity: 1 }], paymentMethod: 'CASH' })).status).toBe(403);
  });
  it('UPI webhook is disabled without a secret and rejects bad signatures with one', async () => {
    expect((await request(app).post('/api/payments/upi/webhook').send({ a: 1 })).status).toBe(501);
    process.env.UPI_WEBHOOK_SECRET = 's3cret'; const r = await request(app).post('/api/payments/upi/webhook').set('x-signature', 'deadbeef').set('content-type', 'application/json').send('{"orderNo":"x"}'); expect(r.status).toBe(401); delete process.env.UPI_WEBHOOK_SECRET;
  });
});

describe('multi-college separation and super admin', () => {
  let college2: any;
  it('super admin creates a second college with its own admin; it starts empty', async () => {
    const s = await login('superadmin@aaacanteen.local');
    const r = await s.post('/api/super/colleges').send({ name: 'XYZ Institute of Technology', code: 'xyz', emailDomain: 'xyz.edu', theme: { primary: '#006400' }, admin: { fullName: 'XYZ Admin', email: 'admin@xyz.edu', password: 'Passw0rd!' } });
    expect(r.status).toBe(201); college2 = r.body; expect(r.body.code).toBe('XYZ');
    const x = await login('admin@xyz.edu', 'Passw0rd!');
    expect((await x.get('/api/admin/canteens')).body).toEqual([]);
    const cn = await x.post('/api/admin/canteens').send({ name: 'Main Canteen', location: 'Block A' }); expect(cn.status).toBe(201);
    expect((await request(app).get('/api/colleges')).body).toHaveLength(2);
    expect((await request(app).get(`/api/colleges/${G.college.id}/canteens`)).body).toHaveLength(2);
  });
  it('college admins cannot see or manage another college\'s users, canteens or orders', async () => {
    const x = await login('admin@xyz.edu', 'Passw0rd!'); const [stu] = await db.select().from(schema.users).where(eq(schema.users.email, 'student@aaacet.ac.in'));
    expect((await x.get('/api/admin/users')).body.every((u: any) => u.collegeId === college2.id)).toBe(true);
    expect((await x.post(`/api/admin/users/${stu.id}/deactivate`).send({})).status).toBe(404);
    expect((await x.put(`/api/admin/canteens/${G.oxford.id}`).send({ name: 'Hacked' })).status).toBe(404);
    expect((await x.get(`/api/canteens/${G.oxford.id}/food`)).status).toBe(403);
    expect((await x.get(`/api/canteens/${G.oxford.id}/stock/dashboard`)).status).toBe(403);
    expect((await x.post('/api/super/colleges').send({})).status).toBe(403);
    expect((await x.get(`/api/admin/orders?collegeId=${G.college.id}`)).body.every((o: any) => o.o.canteenId !== G.oxford.id)).toBe(true);
  });
  it('a student of college A cannot order in college B; guests can; college admin cannot grant COLLEGE_ADMIN', async () => {
    const x = await login('admin@xyz.edu', 'Passw0rd!'); const cn = (await x.get('/api/admin/canteens')).body[0];
    const f = (await x.post(`/api/canteens/${cn.id}/food`).send({ name: 'Upma', price: 20, initialQty: 5 })).body; await x.post(`/api/food/${f.id}/publish`).send({});
    expect((await (await login('student@aaacet.ac.in')).post('/api/orders').send({ canteenId: cn.id, items: [{ foodItemId: f.id, quantity: 1 }], paymentMethod: 'CASH' })).status).toBe(403);
    expect((await request(app).post('/api/orders').send(body(cn.id, [{ foodItemId: f.id, quantity: 1 }]))).status).toBe(201);
    const [t] = await db.select().from(schema.users).where(eq(schema.users.email, 'teacher@aaacet.ac.in'));
    const a = await login('admin@aaacet.ac.in'); expect((await a.post(`/api/admin/users/${t.id}/approve`).send({ roles: ['COLLEGE_ADMIN'] })).status).toBe(403);
  });
  it('admin can deactivate/reactivate a canteen; deactivated canteens leave the public list and refuse orders', async () => {
    const a = await login('admin@aaacet.ac.in'); const f = await food(G.cambridge.id, 'Curd Rice');
    await a.put(`/api/admin/canteens/${G.cambridge.id}`).send({ isActive: false });
    expect((await request(app).get(`/api/colleges/${G.college.id}/canteens`)).body.map((c: any) => c.slug)).toEqual(['oxford-block']);
    expect((await request(app).post('/api/orders').send(body(G.cambridge.id, [{ foodItemId: f.id, quantity: 1 }]))).status).toBe(404);
    await a.put(`/api/admin/canteens/${G.cambridge.id}`).send({ isActive: true });
    expect((await request(app).get(`/api/colleges/${G.college.id}/canteens`)).body).toHaveLength(2);
  });
  it('admin overview, reports, theme and inventory work', async () => {
    const a = await login('admin@aaacet.ac.in');
    const ov = (await a.get('/api/admin/overview')).body; expect(ov.ordersToday).toBeGreaterThan(0); expect(Array.isArray(ov.lowStock)).toBe(true);
    expect((await a.get('/api/admin/reports/sales')).body.length).toBeGreaterThan(0);
    expect((await a.put('/api/admin/theme').send({ primary: '#112233' })).body.primary).toBe('#112233'); expect((await a.put('/api/admin/theme').send({ primary: 'red' })).status).toBe(400);
    expect((await a.get('/api/admin/inventory')).body.length).toBeGreaterThan(20);
    expect((await (await login('superadmin@aaacanteen.local')).get('/api/super/overview')).body.colleges).toBe(2);
  });
});

describe('authoritative order stock availability', () => {
  it('checks food and combined ingredient requirements correctly', async () => {
    const [foodA] = await db.insert(schema.foodItems).values({
      canteenId: G.oxford.id,
      name: 'Availability Test Food A',
      price: '20.00',
      isPublished: true,
      availableQty: 10,
    }).returning();

    const [foodB] = await db.insert(schema.foodItems).values({
      canteenId: G.oxford.id,
      name: 'Availability Test Food B',
      price: '30.00',
      isPublished: true,
      availableQty: 10,
    }).returning();

    const [flour] = await db.insert(schema.ingredients).values({
      canteenId: G.oxford.id,
      name: 'Availability Test Flour',
      unit: 'kg',
      currentQty: '1.000',
    }).returning();

    const [sugar] = await db.insert(schema.ingredients).values({
      canteenId: G.oxford.id,
      name: 'Availability Test Sugar',
      unit: 'kg',
      currentQty: '0.200',
    }).returning();

    await db.insert(schema.recipes).values([
      {
        foodItemId: foodA.id,
        ingredientId: flour.id,
        qtyPerServing: '0.250',
      },
      {
        foodItemId: foodB.id,
        ingredientId: flour.id,
        qtyPerServing: '0.250',
      },
      {
        foodItemId: foodB.id,
        ingredientId: sugar.id,
        qtyPerServing: '0.100',
      },
    ]);

    const items = [
      { foodItemId: foodA.id, quantity: 2 },
      { foodItemId: foodB.id, quantity: 2 },
    ];

    // Sufficient stock: flour 1.000 kg, sugar 0.200 kg.
    const sufficient = await db.transaction((tx) =>
      checkOrderStockAvailability(tx, {
        canteenId: G.oxford.id,
        items,
      }),
    );

    expect(sufficient.available).toBe(true);
    expect(sufficient.foodShortages).toHaveLength(0);
    expect(sufficient.ingredientShortages).toHaveLength(0);

    // Reduce sugar stock to create an ingredient shortage.
    await db.update(schema.ingredients)
      .set({ currentQty: '0.100' })
      .where(eq(schema.ingredients.id, sugar.id));

    const shortage = await db.transaction((tx) =>
      checkOrderStockAvailability(tx, {
        canteenId: G.oxford.id,
        items,
      }),
    );

    expect(shortage.available).toBe(false);
    expect(shortage.ingredientShortages).toHaveLength(1);
    expect(shortage.ingredientShortages[0].ingredientId).toBe(sugar.id);
    expect(shortage.ingredientShortages[0].required).toBe(0.2);
    expect(shortage.ingredientShortages[0].available).toBe(0.1);
    expect(shortage.ingredientShortages[0].missing).toBe(0.1);

    // Reduce food stock to create a food shortage too.
    await db.update(schema.foodItems)
      .set({ availableQty: 1 })
      .where(eq(schema.foodItems.id, foodA.id));

    const foodShortage = await db.transaction((tx) =>
      checkOrderStockAvailability(tx, {
        canteenId: G.oxford.id,
        items,
      }),
    );

    expect(foodShortage.available).toBe(false);
    expect(foodShortage.foodShortages.some(
      (item) => item.foodItemId === foodA.id,
    )).toBe(true);
  });

  it('rejects an empty cart and invalid quantities', async () => {
    await expect(
      db.transaction((tx) =>
        checkOrderStockAvailability(tx, {
          canteenId: G.oxford.id,
          items: [],
        }),
      ),
    ).rejects.toThrow('Cart is empty');

    await expect(
      db.transaction((tx) =>
        checkOrderStockAvailability(tx, {
          canteenId: G.oxford.id,
          items: [
            { foodItemId: '00000000-0000-0000-0000-000000000000', quantity: 0 },
          ],
        }),
      ),
    ).rejects.toThrow('Quantity must be 1-20');
  });
  it('rejects recipe ingredients belonging to another canteen', async () => {
  const [testFood] = await db.insert(schema.foodItems).values({
    canteenId: G.oxford.id,
    name: 'Cross Canteen Test Food',
    price: '25.00',
    isPublished: true,
    availableQty: 5,
  }).returning();

  const [otherIngredient] = await db.insert(schema.ingredients).values({
    canteenId: G.cambridge.id,
    name: 'Other Canteen Ingredient',
    unit: 'kg',
    currentQty: '5.000',
  }).returning();

  await db.insert(schema.recipes).values({
    foodItemId: testFood.id,
    ingredientId: otherIngredient.id,
    qtyPerServing: '0.100',
  });

  await expect(
    db.transaction((tx) =>
      checkOrderStockAvailability(tx, {
        canteenId: G.oxford.id,
        items: [{ foodItemId: testFood.id, quantity: 1 }],
      }),
    ),
  ).rejects.toThrow('Invalid recipe');
});
});
describe('order stock reservation lifecycle', () => {
  it('reserves ingredient stock and commits it exactly once', async () => {
    const [f] = await db.insert(schema.foodItems).values({
  canteenId: G.oxford.id,
  name: 'Reservation Test Dosa',
  price: '25.00',
  isPublished: true,
  availableQty: 10,
}).returning();
    await setQty(f.id, 10);

    const [ingredient] = await db.insert(schema.ingredients).values({
      canteenId: G.oxford.id,
      name: 'Reservation Test Rice',
      unit: 'kg',
      currentQty: '5.000',
      minThreshold: '0.500',
    }).returning();

    await db.insert(schema.recipes).values({
      foodItemId: f.id,
      ingredientId: ingredient.id,
      qtyPerServing: '0.250',
    });

    const response = await request(app)
      .post('/api/orders')
      .send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 2 }]));

    expect(response.status).toBe(201);
    const orderId = response.body.id;

    const reservation = await db.transaction((tx) =>
      reserveOrderStock(tx, orderId),
    );

    expect(reservation.status).toBe('ACTIVE');

    const [afterReserve] = await db.select()
      .from(schema.ingredients)
      .where(eq(schema.ingredients.id, ingredient.id));

    expect(Number(afterReserve.currentQty)).toBe(4.5);

    // Repeating reservation must not deduct stock twice.
    const repeated = await db.transaction((tx) =>
      reserveOrderStock(tx, orderId),
    );

    expect(repeated.id).toBe(reservation.id);

    const committed = await db.transaction((tx) =>
      commitOrderStock(tx, orderId),
    );

    expect(committed.status).toBe('COMMITTED');

    const [afterCommit] = await db.select()
      .from(schema.ingredients)
      .where(eq(schema.ingredients.id, ingredient.id));

    expect(Number(afterCommit.currentQty)).toBe(4.5);

    // Repeating commit must not create duplicate USED transactions.
    await db.transaction((tx) => commitOrderStock(tx, orderId));

    const usedTransactions = await db.select()
      .from(schema.stockTransactions)
      .where(
        and(
          eq(schema.stockTransactions.referenceId, orderId),
          eq(schema.stockTransactions.ingredientId, ingredient.id),
          eq(schema.stockTransactions.type, 'USED'),
        ),
      );

    expect(usedTransactions).toHaveLength(1);
  });

  it('releases food and ingredient stock exactly once', async () => {
  const [f] = await db.insert(schema.foodItems).values({
  canteenId: G.oxford.id,
  name: 'Release Test Dosa',
  price: '25.00',
  isPublished: true,
  availableQty: 10,
}).returning();
  await setQty(f.id, 10);

    const [ingredient] = await db.insert(schema.ingredients).values({
      canteenId: G.oxford.id,
      name: 'Release Test Rice',
      unit: 'kg',
      currentQty: '5.000',
    }).returning();

    await db.insert(schema.recipes).values({
      foodItemId: f.id,
      ingredientId: ingredient.id,
      qtyPerServing: '0.250',
    });

    const response = await request(app)
      .post('/api/orders')
      .send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 2 }]));

    expect(response.status).toBe(201);
    const orderId = response.body.id;

    await db.transaction((tx) => reserveOrderStock(tx, orderId));

    expect(await qty(f.id)).toBe(8);

    const released = await db.transaction((tx) =>
      releaseOrderStock(tx, orderId),
    );

    expect(released.status).toBe('RELEASED');
    expect(await qty(f.id)).toBe(10);

    const [afterRelease] = await db.select()
      .from(schema.ingredients)
      .where(eq(schema.ingredients.id, ingredient.id));

    expect(Number(afterRelease.currentQty)).toBe(5);

    // Repeating release must not restore stock twice.
    await db.transaction((tx) => releaseOrderStock(tx, orderId));

    expect(await qty(f.id)).toBe(10);

    const [finalIngredient] = await db.select()
      .from(schema.ingredients)
      .where(eq(schema.ingredients.id, ingredient.id));

    expect(Number(finalIngredient.currentQty)).toBe(5);
  });
});


describe('order notifications and feedback', () => {
  it('creates one notification per status (PREPARING, READY, COLLECTED) with no duplicate on repeated READY, and supports GET/POST feedback', async () => {
    const f = await food(G.oxford.id, 'Idli');
    await setQty(f.id, 10);

    const s = await login('student@aaacet.ac.in');
    const k = await login('kitchen.oxford@aaacet.ac.in');
    const c = await login('counter.oxford@aaacet.ac.in');
    const col = await login('counter.oxford@aaacet.ac.in');

    const orderRes = await s.post('/api/orders').send({
      canteenId: G.oxford.id,
      items: [{ foodItemId: f.id, quantity: 1 }],
      paymentMethod: 'CASH',
    });
    expect(orderRes.status).toBe(201);
    const o = orderRes.body;

    // Feedback before collection -> 409; GET -> null
    expect((await s.get(`/api/orders/${o.id}/feedback`)).body).toBeNull();
    expect((await s.post(`/api/orders/${o.id}/feedback`).send({ rating: 5, comment: 'Too early' })).status).toBe(409);

    // Pay cash
    expect((await c.post(`/api/orders/${o.id}/payment`).send({ status: 'PAID' })).status).toBe(200);

    // Move ACCEPTED -> PREPARING -> READY
    expect((await k.post(`/api/orders/${o.id}/status`).send({ status: 'ACCEPTED' })).status).toBe(200);
    expect((await k.post(`/api/orders/${o.id}/status`).send({ status: 'PREPARING' })).status).toBe(200);
    expect((await k.post(`/api/orders/${o.id}/status`).send({ status: 'READY' })).status).toBe(200);

    // Repeated READY notification call must not duplicate
    const { notifyOrderStatus } = await import('../src/services/notify.js');
    await notifyOrderStatus(o.id, o.userId, o.orderNo, 'READY');

    // Collect
    expect((await col.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: o.tokenCode })).status).toBe(200);

    // Check notifications for this order
    const notifsRes = await s.get('/api/notifications');
    expect(notifsRes.status).toBe(200);
    const notifsList = Array.isArray(notifsRes.body) ? notifsRes.body : notifsRes.body.items;
    const orderNotifs = notifsList.filter((n: any) => String(n.kind).startsWith(`ORDER|${o.id}|`));
    const kinds = orderNotifs.map((n: any) => n.kind);
    expect(kinds).toContain(`ORDER|${o.id}|PREPARING`);
    expect(kinds).toContain(`ORDER|${o.id}|READY`);
    expect(kinds).toContain(`ORDER|${o.id}|COLLECTED`);
    expect(kinds.filter((k: string) => k === `ORDER|${o.id}|READY`)).toHaveLength(1);
    for (const n of orderNotifs) expect(n.isRead).toBe(false);

    // Feedback after collection -> 201, and GET returns saved feedback
    expect((await s.post(`/api/orders/${o.id}/feedback`).send({ rating: 5, comment: 'Great idli!' })).status).toBe(201);
    const fbGet = await s.get(`/api/orders/${o.id}/feedback`);
    expect(fbGet.status).toBe(200);
    expect(fbGet.body.rating).toBe(5);
    expect(fbGet.body.comment).toBe('Great idli!');
  });
});


describe('role-targeted notifications', () => {
  it('READY with pending payment creates Verify payment for counter and not student; UPI order notifies kitchen; customer status does not notify staff; repeated READY does not duplicate', async () => {
    const f = await food(G.oxford.id, 'Idli');
    await setQty(f.id, 10);

    const s = await login('student@aaacet.ac.in');
    const k = await login('kitchen.oxford@aaacet.ac.in');
    const c = await login('counter.oxford@aaacet.ac.in');

    // Place UPI order (unpaid) -> should notify kitchen
    const orderRes = await s.post('/api/orders').send({
      canteenId: G.oxford.id,
      items: [{ foodItemId: f.id, quantity: 1 }],
      paymentMethod: 'UPI',
    });
    expect(orderRes.status).toBe(201);
    const o = orderRes.body;

    const kNotifs = (await k.get('/api/notifications')).body;
    const kList = Array.isArray(kNotifs) ? kNotifs : kNotifs.items;
    expect(kList.some((n: any) => n.kind === `KITCHEN_NEW|${o.id}` && n.body.includes('Payment pending'))).toBe(true);

    // Move ACCEPTED -> PREPARING -> READY while payment is still PENDING
    expect((await k.post(`/api/orders/${o.id}/status`).send({ status: 'ACCEPTED' })).status).toBe(200);
    expect((await k.post(`/api/orders/${o.id}/status`).send({ status: 'PREPARING' })).status).toBe(200);
    expect((await k.post(`/api/orders/${o.id}/status`).send({ status: 'READY' })).status).toBe(200);

    // Counter gets "Verify payment", student does not
    const cNotifs = (await c.get('/api/notifications')).body;
    const cList = Array.isArray(cNotifs) ? cNotifs : cNotifs.items;
    expect(cList.filter((n: any) => n.kind === `VERIFY_PAY|${o.id}` && n.title.startsWith('Verify payment'))).toHaveLength(1);
    // Customer ORDER|... notifications must NOT go to staff
    expect(cList.some((n: any) => String(n.kind).startsWith(`ORDER|${o.id}|`))).toBe(false);
    expect(kList.some((n: any) => String(n.kind).startsWith(`ORDER|${o.id}|`))).toBe(false);

    const sNotifs = (await s.get('/api/notifications')).body;
    const sList = Array.isArray(sNotifs) ? sNotifs : sNotifs.items;
    expect(sList.some((n: any) => n.kind === `VERIFY_PAY|${o.id}`)).toBe(false);

    // Repeated READY must not duplicate
    const { notifyOrderStatus, notifyCounterVerifyPayment } = await import('../src/services/notify.js');
    await notifyOrderStatus(o.id, o.userId, o.orderNo, 'READY');
    await notifyCounterVerifyPayment(G.oxford.id, o.id, o.orderNo);

    const sNotifs2 = (await s.get('/api/notifications')).body;
    const sList2 = Array.isArray(sNotifs2) ? sNotifs2 : sNotifs2.items;
    expect(sList2.filter((n: any) => n.kind === `ORDER|${o.id}|READY`)).toHaveLength(1);

    const cNotifs2 = (await c.get('/api/notifications')).body;
    const cList2 = Array.isArray(cNotifs2) ? cNotifs2 : cNotifs2.items;
    expect(cList2.filter((n: any) => n.kind === `VERIFY_PAY|${o.id}`)).toHaveLength(1);
  });
});
