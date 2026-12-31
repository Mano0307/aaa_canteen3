import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'node:crypto';
import request from 'supertest';
import { eq, and, desc, inArray } from 'drizzle-orm';
import { db, pool, schema } from '../src/db/index.js';
import { resetDatabase, runSeed } from '../src/seed.js';
import { todayStr } from '../src/lib/util.js';
import { app, login, ids, food, guest } from './helpers.js';
import * as realtime from '../src/realtime.js';
import {
  checkOrderStockAvailability,
  reserveOrderStock,
  commitOrderStock,
  releaseOrderStock,
} from '../src/services/stock.js';

let G: Awaited<ReturnType<typeof ids>>;
let dailyMenuIds: string[] = [];
async function setupPublishedDailyMenu(canteenId: string, excludedName?: string) {
  await db.insert(schema.dailyMenus).values({
    canteenId, menuDate: todayStr(), isPublished: true, publishedAt: new Date(),
  }).onConflictDoUpdate({
    target: [schema.dailyMenus.canteenId, schema.dailyMenus.menuDate],
    set: { isPublished: true, publishedAt: new Date() },
  });
  const [menu] = await db.select().from(schema.dailyMenus)
    .where(and(eq(schema.dailyMenus.canteenId, canteenId), eq(schema.dailyMenus.menuDate, todayStr())));
  const foods = await db.select().from(schema.foodItems).where(eq(schema.foodItems.canteenId, canteenId));
  for (const f of foods) {
    if (f.name === excludedName) {
      await db.delete(schema.dailyMenuItems)
        .where(and(eq(schema.dailyMenuItems.dailyMenuId, menu.id), eq(schema.dailyMenuItems.foodItemId, f.id)));
    } else {
      await db.insert(schema.dailyMenuItems)
        .values({ dailyMenuId: menu.id, foodItemId: f.id, quantity: f.availableQty })
        .onConflictDoUpdate({
          target: [schema.dailyMenuItems.dailyMenuId, schema.dailyMenuItems.foodItemId],
          set: { quantity: f.availableQty },
        });
    }
  }
  dailyMenuIds.push(menu.id);
}
beforeAll(async () => {
  await resetDatabase(); await runSeed(); G = await ids();
  await setupPublishedDailyMenu(G.oxford.id, 'Onion Dosa');
  await setupPublishedDailyMenu(G.cambridge.id);
});
afterAll(async () => {
  if (dailyMenuIds.length) await db.delete(schema.dailyMenus).where(inArray(schema.dailyMenus.id, dailyMenuIds));
  await pool.end();
});
const body = (canteenId: string, items: { foodItemId: string; quantity: number }[], extra: any = {}) => ({ canteenId, items, paymentMethod: 'CASH', guest, ...extra });
const qty = async (id: string) => (await db.select().from(schema.foodItems).where(eq(schema.foodItems.id, id)))[0].availableQty;
const setQty = (id: string, n: number) => db.update(schema.foodItems).set({ availableQty: n }).where(eq(schema.foodItems.id, id));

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
  it('hides and rejects an item absent from today\'s published daily menu, and shows+allows published daily menu items', async () => {
    const f = await food(G.oxford.id, 'Onion Dosa');
    const oxMenu = await request(app).get(`/api/canteens/${G.oxford.id}/menu`);
    expect(oxMenu.status).toBe(200);
    expect(oxMenu.body.items.map((i: any) => i.name)).not.toContain('Onion Dosa');

    const r = await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 1 }]));
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('ITEM_UNAVAILABLE');

    // Seeded Cambridge item on today's published daily menu (Curd Rice) is visible and orderable
    const curdRice = await food(G.cambridge.id, 'Curd Rice');
    const cbMenu = await request(app).get(`/api/canteens/${G.cambridge.id}/menu`);
    expect(cbMenu.status).toBe(200);
    expect(cbMenu.body.items.map((i: any) => i.name)).toContain('Curd Rice');

    const ok = await request(app).post('/api/orders').send(body(G.cambridge.id, [{ foodItemId: curdRice.id, quantity: 1 }]));
    expect(ok.status).toBe(201);
    expect(ok.body.items[0].nameSnapshot).toBe('Curd Rice');

    // Cancel test order to restore stock cleanly
    await request(app).post(`/api/orders/${ok.body.id}/cancel`).query({ phone: guest.phone });
  });
  it('publishing an item upserts today\'s daily menu without creating duplicate menu rows', async () => {
    const c = await login('counter.oxford@aaacet.ac.in');
    const f = await food(G.oxford.id, 'Plain Dosa');
    const beforeMenus = await db.select().from(schema.dailyMenus)
      .where(and(eq(schema.dailyMenus.canteenId, G.oxford.id), eq(schema.dailyMenus.menuDate, todayStr())));
    expect(beforeMenus).toHaveLength(1);

    const pub = await c.post(`/api/food/${f.id}/publish`).send({ quantity: f.availableQty });
    expect(pub.status).toBe(200);

    const afterMenus = await db.select().from(schema.dailyMenus)
      .where(and(eq(schema.dailyMenus.canteenId, G.oxford.id), eq(schema.dailyMenus.menuDate, todayStr())));
    expect(afterMenus).toHaveLength(1);
    const dmi = await db.select().from(schema.dailyMenuItems)
      .where(and(eq(schema.dailyMenuItems.dailyMenuId, afterMenus[0].id), eq(schema.dailyMenuItems.foodItemId, f.id)));
    expect(dmi).toHaveLength(1);
  });
  it('staff food and admin inventory reflect today\'s published daily menu, and unpublish removes today\'s entry', async () => {
    const c = await login('counter.oxford@aaacet.ac.in');
    const a = await login('admin@aaacet.ac.in');
    const onion = await food(G.oxford.id, 'Onion Dosa');
    const curd = await food(G.cambridge.id, 'Curd Rice');

    // Onion Dosa has food_items.is_published = true, but is absent from today's daily_menu_items
    const staffFood = (await c.get(`/api/canteens/${G.oxford.id}/food`)).body;
    const onionStaff = staffFood.find((i: any) => i.id === onion.id);
    expect(onionStaff.isPublished).toBe(false);
    expect(onionStaff.itemPublished).toBe(true);
    expect(onionStaff.inTodayMenu).toBe(false);

    const inv = (await a.get('/api/admin/inventory')).body;
    const onionInv = inv.find((i: any) => i.id === onion.id);
    const curdInv = inv.find((i: any) => i.id === curd.id);
    expect(onionInv.published).toBe(false);
    expect(onionInv.itemPublished).toBe(true);
    expect(onionInv.inTodayMenu).toBe(false);
    expect(curdInv.published).toBe(true);
    expect(curdInv.itemPublished).toBe(true);
    expect(curdInv.inTodayMenu).toBe(true);

    // Publishing removes ambiguity, and unpublishing removes today's daily_menu_items row safely
    const plain = await food(G.oxford.id, 'Plain Dosa');
    try {
      const unpub = await c.post(`/api/food/${plain.id}/unpublish`).send({});
      expect(unpub.status).toBe(200);
      expect(unpub.body.isPublished).toBe(false);
      expect(unpub.body.itemPublished).toBe(false);
      expect(unpub.body.inTodayMenu).toBe(false);

      const [menu] = await db.select().from(schema.dailyMenus)
        .where(and(eq(schema.dailyMenus.canteenId, G.oxford.id), eq(schema.dailyMenus.menuDate, todayStr())));
      const afterUnpub = await db.select().from(schema.dailyMenuItems)
        .where(and(eq(schema.dailyMenuItems.dailyMenuId, menu.id), eq(schema.dailyMenuItems.foodItemId, plain.id)));
      expect(afterUnpub).toHaveLength(0);
    } finally {
      await c.post(`/api/food/${plain.id}/publish`).send({ quantity: plain.availableQty });
    }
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
  it('rejects duplicate lines whose combined quantity exceeds 20', async () => {
    const f = await food(G.oxford.id, 'Onion Dosa');
    const r = await request(app).post('/api/orders').send(body(G.oxford.id, [
      { foodItemId: f.id, quantity: 20 },
      { foodItemId: f.id, quantity: 1 },
    ]));
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('Quantity must be 1-20');
  });
  it('allows a TEACHER user to create an order', async () => {
    const teacher = await login('teacher@aaacet.ac.in');
    const f = await food(G.oxford.id, 'Chapati');
    const before = await qty(f.id);
    let orderId: string | undefined;
    try {
      const r = await teacher.post('/api/orders').send({
        canteenId: G.oxford.id,
        items: [{ foodItemId: f.id, quantity: 1 }],
        paymentMethod: 'CASH',
      });
      expect(r.status).toBe(201);
      orderId = r.body.id;
      expect(r.body.userId).toBeTruthy();
      expect(r.body.type).toBe('WALKIN');
    } finally {
      if (orderId) {
        await db.delete(schema.orderItems).where(eq(schema.orderItems.orderId, orderId));
        await db.delete(schema.orders).where(eq(schema.orders.id, orderId));
      }
      await setQty(f.id, before);
    }
  });
  it('cancelling returns stock and voids the token; collected orders cannot be cancelled', async () => {
    const f = await food(G.oxford.id, 'Masala Dosa'); await setQty(f.id, 10);
    const o = (await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 3 }]))).body; expect(await qty(f.id)).toBe(7);
    const c = await request(app).post(`/api/orders/${o.id}/cancel`).query({ phone: guest.phone }); expect(c.status).toBe(200); expect(c.body.status).toBe('CANCELLED'); expect(await qty(f.id)).toBe(10);
    expect((await request(app).post(`/api/orders/${o.id}/cancel`).query({ phone: guest.phone })).status).toBeGreaterThanOrEqual(400); expect(await qty(f.id)).toBe(10); // no double restore
    const k = await login('collect.oxford@aaacet.ac.in'); const v = await k.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: o.tokenCode }); expect(v.body.result).toBe('INVALID_TOKEN');
  });
  it('prices come from the server, not the client', async () => {
    const f = await food(G.oxford.id, 'Chapati'); await setQty(f.id, 10);
    const r = await request(app).post('/api/orders').send({ ...body(G.oxford.id, [{ foodItemId: f.id, quantity: 2 }]), total: 1, items: [{ foodItemId: f.id, quantity: 2, price: 0.01 }] });
    expect(r.status).toBe(201); expect(r.body.total).toBe('50.00'); expect(r.body.items[0].unitPrice).toBe('25.00');
  });
});

describe('order lifecycle, token verification and one-time collection', () => {
  let order: any; let item: any;
  const kitchen = () => login('kitchen.oxford@aaacet.ac.in'); const counter = () => login('counter.oxford@aaacet.ac.in'); const collector = () => login('collect.oxford@aaacet.ac.in');
  it('guest places an order and gets order no, token, QR, PENDING payment', async () => {
    item = await food(G.oxford.id, 'Plain Dosa'); await setQty(item.id, 50);
    const r = await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: item.id, quantity: 2 }]));
    expect(r.status).toBe(201); order = r.body; expect(order.orderNo).toMatch(/^AAA-\d{6}-\d+$/); expect(order.tokenCode).toMatch(/^[A-HJ-NP-Z2-9]{6}$/); expect(order.qr).toMatch(/^data:image\/png;base64,/);
    expect(order.status).toBe('PLACED'); expect(order.payment.status).toBe('PENDING'); expect(order.canteenName).toBe('Oxford Block Canteen'); expect(order.type).toBe('GUEST');
  });
  it('guest can track only with matching phone; others cannot read the order', async () => {
    expect((await request(app).get('/api/orders/track').query({ orderNo: order.orderNo, phone: guest.phone })).status).toBe(200);
    expect((await request(app).get('/api/orders/track').query({ orderNo: order.orderNo, phone: '9999999999' })).status).toBe(404);
    expect((await request(app).get(`/api/orders/${order.id}`)).status).toBe(403);
    expect((await (await login('student@aaacet.ac.in')).get(`/api/orders/${order.id}`)).status).toBe(403);
    expect((await (await login('counter.cambridge@aaacet.ac.in')).get(`/api/orders/${order.id}`)).status).toBe(403);
  });
  it('logged-in student can track their own order; another student cannot; guest tracking stays enforced', async () => {
    const s1 = await login('student@aaacet.ac.in');
    const admin = await login('admin@aaacet.ac.in');
    const otherEmail = 'other.student.track@aaacet.ac.in';
    const otherPass = 'TrackTest123!';
    const created = await admin.post('/api/admin/users').send({
      fullName: 'Other Student',
      email: otherEmail,
      password: otherPass,
      role: 'STUDENT',
      departmentId: G.dept.id,
    });
    expect(created.status).toBe(201);
    const otherUserId = created.body.id;

    const beforeQty = await qty(item.id);
    let studentOrderId: string | undefined;
    try {
      const placed = await s1.post('/api/orders').send({
        canteenId: G.oxford.id,
        items: [{ foodItemId: item.id, quantity: 1 }],
        paymentMethod: 'CASH',
      });
      expect(placed.status).toBe(201);
      studentOrderId = placed.body.id;

      // Owner student can track with matching orderNo (with phone or without phone)
      const ownWithPhone = await s1.get('/api/orders/track').query({ orderNo: placed.body.orderNo, phone: '9876543210' });
      expect(ownWithPhone.status).toBe(200);
      expect(ownWithPhone.body.id).toBe(placed.body.id);

      const ownWithoutPhone = await s1.get('/api/orders/track').query({ orderNo: placed.body.orderNo });
      expect(ownWithoutPhone.status).toBe(200);
      expect(ownWithoutPhone.body.id).toBe(placed.body.id);

      // Another student cannot track the first student's order
      const s2 = await login(otherEmail, otherPass);
      const otherTrack = await s2.get('/api/orders/track').query({ orderNo: placed.body.orderNo, phone: '9876543210' });
      expect(otherTrack.status).toBe(404);
      expect(otherTrack.body.error).toBe('No matching order');

      // Unauthenticated request cannot track a student's order
      const anonTrack = await request(app).get('/api/orders/track').query({ orderNo: placed.body.orderNo, phone: '9876543210' });
      expect(anonTrack.status).toBe(404);
      expect(anonTrack.body.error).toBe('No matching order');

      // Guest tracking still works with correct phone and returns 404 with wrong phone
      const guestOk = await request(app).get('/api/orders/track').query({ orderNo: order.orderNo, phone: guest.phone });
      expect(guestOk.status).toBe(200);
      expect(guestOk.body.id).toBe(order.id);
      const guestBad = await request(app).get('/api/orders/track').query({ orderNo: order.orderNo, phone: '9999999999' });
      expect(guestBad.status).toBe(404);
      expect(guestBad.body.error).toBe('No matching order');
    } finally {
      if (studentOrderId) {
        await db.delete(schema.orders).where(eq(schema.orders.id, studentOrderId));
      }
      await setQty(item.id, beforeQty);
      if (otherUserId) {
        await db.delete(schema.users).where(eq(schema.users.id, otherUserId));
      }
    }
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
    const cam = await login('collect.cambridge@aaacet.ac.in');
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

    const [oxfordMenu] = await db.select()
      .from(schema.dailyMenus)
      .where(and(eq(schema.dailyMenus.canteenId, G.oxford.id), eq(schema.dailyMenus.menuDate, todayStr())));
    await db.insert(schema.dailyMenuItems).values({
      dailyMenuId: oxfordMenu.id,
      foodItemId: f.id,
      quantity: f.availableQty,
    });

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

    const [oxfordMenu] = await db.select()
      .from(schema.dailyMenus)
      .where(and(eq(schema.dailyMenus.canteenId, G.oxford.id), eq(schema.dailyMenus.menuDate, todayStr())));
    await db.insert(schema.dailyMenuItems).values({
      dailyMenuId: oxfordMenu.id,
      foodItemId: f.id,
      quantity: f.availableQty,
    });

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

describe('Task 1: order idempotency and daily queue numbers', () => {
  it('replays identical POST /api/orders with same Idempotency-Key without creating duplicate order or deducting stock twice', async () => {
    const f = await food(G.oxford.id, 'Idli');
    await setQty(f.id, 10);
    const key = `idem-replay-${crypto.randomUUID()}`;
    const payload = body(G.oxford.id, [{ foodItemId: f.id, quantity: 2 }]);

    const first = await request(app).post('/api/orders').set('idempotency-key', key).send(payload);
    expect(first.status).toBe(201);
    expect(await qty(f.id)).toBe(8);

    const second = await request(app).post('/api/orders').set('idempotency-key', key).send(payload);
    expect(second.status).toBe(201);
    expect(second.body.id).toBe(first.body.id);
    expect(second.body.orderNo).toBe(first.body.orderNo);
    expect(second.body.tokenCode).toBe(first.body.tokenCode);
    expect(await qty(f.id)).toBe(8);
  });

  it('replays counter-order with recordPaid: true idempotently without PAYMENT_FINAL or double deduction', async () => {
    const c = await login('counter.oxford@aaacet.ac.in');
    const f = await food(G.oxford.id, 'Tea');
    await setQty(f.id, 20);
    const key = `idem-counter-${crypto.randomUUID()}`;
    const payload = {
      items: [{ foodItemId: f.id, quantity: 2 }],
      paymentMethod: 'CASH',
      recordPaid: true,
    };

    const first = await c.post(`/api/canteens/${G.oxford.id}/counter-orders`).set('idempotency-key', key).send(payload);
    expect(first.status).toBe(201);
    expect(first.body.payment.status).toBe('PAID');
    expect(await qty(f.id)).toBe(18);

    const second = await c.post(`/api/canteens/${G.oxford.id}/counter-orders`).set('idempotency-key', key).send(payload);
    expect(second.status).toBe(201);
    expect(second.body.id).toBe(first.body.id);
    expect(second.body.payment.status).toBe('PAID');
    expect(await qty(f.id)).toBe(18);

    // Changing recordPaid with the same key triggers IDEMPOTENCY_MISMATCH
    const mismatch = await c.post(`/api/canteens/${G.oxford.id}/counter-orders`).set('idempotency-key', key).send({
      ...payload,
      recordPaid: false,
    });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.code).toBe('IDEMPOTENCY_MISMATCH');
  });

  it('rejects Idempotency-Key reused with different order details (IDEMPOTENCY_MISMATCH)', async () => {
    const f = await food(G.oxford.id, 'Vada');
    await setQty(f.id, 10);
    const key = `idem-mismatch-${crypto.randomUUID()}`;

    const first = await request(app)
      .post('/api/orders')
      .set('idempotency-key', key)
      .send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 1 }]));
    expect(first.status).toBe(201);
    expect(await qty(f.id)).toBe(9);

    const diffQty = await request(app)
      .post('/api/orders')
      .set('idempotency-key', key)
      .send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 2 }]));
    expect(diffQty.status).toBe(409);
    expect(diffQty.body.code).toBe('IDEMPOTENCY_MISMATCH');
    expect(await qty(f.id)).toBe(9);
  });

  it('rejects in-flight Idempotency-Key with orderId null (IDEMPOTENCY_PENDING)', async () => {
    const f = await food(G.oxford.id, 'Pongal');
    await setQty(f.id, 10);
    const key = `idem-pending-${crypto.randomUUID()}`;
    const requestHash = crypto.createHash('sha256').update(JSON.stringify({
      canteenId: G.oxford.id,
      items: [[f.id, 1]],
      paymentMethod: 'CASH',
      type: 'GUEST',
      pickupTime: null,
      notes: null,
      userId: null,
      guest,
      createdByStaffId: null,
      extra: null,
    })).digest('hex');

    await db.insert(schema.orderIdempotency).values({
      idempotencyKey: key,
      requestHash,
      orderId: null,
    });
    try {
      const r = await request(app)
        .post('/api/orders')
        .set('idempotency-key', key)
        .send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 1 }]));
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('IDEMPOTENCY_PENDING');
      expect(await qty(f.id)).toBe(10);
    } finally {
      await db.delete(schema.orderIdempotency).where(eq(schema.orderIdempotency.idempotencyKey, key));
    }
  });

  it('increments queueNumber per canteen and resets to 1 on a new day', async () => {
    const today = todayStr();
    const yesterday = todayStr(new Date(Date.now() - 86_400_000));
    const [tempCanteen] = await db.insert(schema.canteens).values({
      collegeId: G.college.id,
      name: 'Queue Test Canteen',
      slug: `queue-test-${Date.now()}`,
      isActive: true,
      isOpen: true,
    }).returning();

    let createdFoodId: string | undefined;
    try {
      const [tempFood] = await db.insert(schema.foodItems).values({
        canteenId: tempCanteen.id,
        name: 'Queue Test Idli',
        price: '20.00',
        isPublished: true,
        availableQty: 10,
      }).returning();
      createdFoodId = tempFood.id;

      const [tempMenu] = await db.insert(schema.dailyMenus).values({
        canteenId: tempCanteen.id,
        menuDate: today,
        isPublished: true,
        publishedAt: new Date(),
      }).returning();
      await db.insert(schema.dailyMenuItems).values({
        dailyMenuId: tempMenu.id,
        foodItemId: tempFood.id,
        quantity: 10,
      });

      // Seed yesterday's queue at 99 to prove today's queue resets to 1
      await db.insert(schema.canteenDailyQueues).values({
        canteenId: tempCanteen.id,
        queueDate: yesterday,
        lastNumber: 99,
      });

      const o1 = await request(app).post('/api/orders').send(body(tempCanteen.id, [{ foodItemId: tempFood.id, quantity: 1 }]));
      expect(o1.status).toBe(201);
      expect(o1.body.queueDate).toBe(today);
      expect(o1.body.queueNumber).toBe(1);

      const o2 = await request(app).post('/api/orders').send(body(tempCanteen.id, [{ foodItemId: tempFood.id, quantity: 1 }]));
      expect(o2.status).toBe(201);
      expect(o2.body.queueDate).toBe(today);
      expect(o2.body.queueNumber).toBe(2);

      // Independent canteen queue is unaffected
      const oxItem = await food(G.oxford.id, 'Chapati');
      await setQty(oxItem.id, 10);
      const oOther = await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: oxItem.id, quantity: 1 }]));
      expect(oOther.status).toBe(201);
      expect(oOther.body.queueDate).toBe(today);
      expect(oOther.body.queueNumber).toBeGreaterThanOrEqual(1);
      expect(oOther.body.canteenId).toBe(G.oxford.id);

      const [tempQueueRow] = await db.select().from(schema.canteenDailyQueues)
        .where(and(eq(schema.canteenDailyQueues.canteenId, tempCanteen.id), eq(schema.canteenDailyQueues.queueDate, today)));
      expect(tempQueueRow.lastNumber).toBe(2);

      const [yesterdayQueueRow] = await db.select().from(schema.canteenDailyQueues)
        .where(and(eq(schema.canteenDailyQueues.canteenId, tempCanteen.id), eq(schema.canteenDailyQueues.queueDate, yesterday)));
      expect(yesterdayQueueRow.lastNumber).toBe(99);
    } finally {
      if (createdFoodId) {
        await db.delete(schema.orders).where(eq(schema.orders.canteenId, tempCanteen.id));
      }
      await db.delete(schema.canteens).where(eq(schema.canteens.id, tempCanteen.id));
    }
  });
});

describe('Tasks 2, 4 & 6 remaining backend fixes', () => {
  const stationMap = async (orderId: string) => {
    const rows = await db.select().from(schema.stationOrders).where(eq(schema.stationOrders.orderId, orderId));
    return Object.fromEntries(rows.map((r) => [r.station, r.status]));
  };

  it('tracks KITCHEN and COUNTER station lifecycles separately across advance and collection', async () => {
    const student = await login('student@aaacet.ac.in');
    const kitchen = await login('kitchen.oxford@aaacet.ac.in');
    const counter = await login('counter.oxford@aaacet.ac.in');
    const collector = await login('collect.oxford@aaacet.ac.in');
    const f = await food(G.oxford.id, 'Chapati');
    await setQty(f.id, 10);

    const o = (await student.post('/api/orders').send({
      canteenId: G.oxford.id,
      items: [{ foodItemId: f.id, quantity: 1 }],
      paymentMethod: 'CASH',
    })).body;
    expect(await stationMap(o.id)).toEqual({ KITCHEN: 'PLACED', COUNTER: 'PLACED' });

    await kitchen.post(`/api/orders/${o.id}/status`).send({ status: 'ACCEPTED' });
    expect(await stationMap(o.id)).toEqual({ KITCHEN: 'ACCEPTED', COUNTER: 'PLACED' });

    await kitchen.post(`/api/orders/${o.id}/status`).send({ status: 'PREPARING' });
    expect(await stationMap(o.id)).toEqual({ KITCHEN: 'PREPARING', COUNTER: 'PLACED' });

    await kitchen.post(`/api/orders/${o.id}/status`).send({ status: 'READY' });
    expect(await stationMap(o.id)).toEqual({ KITCHEN: 'READY', COUNTER: 'READY' });

    await counter.post(`/api/orders/${o.id}/payment`).send({ status: 'PAID' });
    const collectRes = await collector.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: o.tokenCode });
    expect(collectRes.status).toBe(200);
    expect(await stationMap(o.id)).toEqual({ KITCHEN: 'READY', COUNTER: 'COLLECTED' });
  });

  it('handles cancel payment statuses (PENDING->FAILED, PAID->REFUNDED, REFUND_REQUIRED preserved), station CANCELLED, and emits to user+canteen', async () => {
    const student = await login('student@aaacet.ac.in');
    const counter = await login('counter.oxford@aaacet.ac.in');
    const f = await food(G.oxford.id, 'Idli');
    await setQty(f.id, 30);

    const emitUserSpy = vi.spyOn(realtime, 'emitToUser');
    const emitCanteenSpy = vi.spyOn(realtime, 'emitToCanteen');
    try {
      // 1) PENDING -> FAILED + sockets + both stations CANCELLED
      const o1 = (await student.post('/api/orders').send({
        canteenId: G.oxford.id,
        items: [{ foodItemId: f.id, quantity: 1 }],
        paymentMethod: 'CASH',
      })).body;
      const c1 = await student.post(`/api/orders/${o1.id}/cancel`).send({});
      expect(c1.status).toBe(200);
      expect(c1.body.payment.status).toBe('FAILED');
      expect(await stationMap(o1.id)).toEqual({ KITCHEN: 'CANCELLED', COUNTER: 'CANCELLED' });
      expect(emitCanteenSpy).toHaveBeenCalledWith(G.oxford.id, 'order:update', { orderId: o1.id, status: 'CANCELLED' });
      expect(emitUserSpy).toHaveBeenCalledWith(o1.userId, 'order:update', { orderId: o1.id, status: 'CANCELLED' });

      // 2) PAID -> REFUNDED
      const o2 = (await student.post('/api/orders').send({
        canteenId: G.oxford.id,
        items: [{ foodItemId: f.id, quantity: 1 }],
        paymentMethod: 'CASH',
      })).body;
      await counter.post(`/api/orders/${o2.id}/payment`).send({ status: 'PAID' });
      const c2 = await student.post(`/api/orders/${o2.id}/cancel`).send({});
      expect(c2.status).toBe(200);
      expect(c2.body.payment.status).toBe('REFUNDED');
      expect(await stationMap(o2.id)).toEqual({ KITCHEN: 'CANCELLED', COUNTER: 'CANCELLED' });

      // 3) REFUND_REQUIRED stays REFUND_REQUIRED on cancel
      const o3 = (await student.post('/api/orders').send({
        canteenId: G.oxford.id,
        items: [{ foodItemId: f.id, quantity: 1 }],
        paymentMethod: 'UPI',
      })).body;
      await db.update(schema.payments).set({ status: 'REFUND_REQUIRED' }).where(eq(schema.payments.orderId, o3.id));
      const c3 = await student.post(`/api/orders/${o3.id}/cancel`).send({});
      expect(c3.status).toBe(200);
      expect(c3.body.payment.status).toBe('REFUND_REQUIRED');
      expect(await stationMap(o3.id)).toEqual({ KITCHEN: 'CANCELLED', COUNTER: 'CANCELLED' });
    } finally {
      emitUserSpy.mockRestore();
      emitCanteenSpy.mockRestore();
    }
  });

  it('includes feedback in orderView and rejects duplicate/concurrent feedback submissions', async () => {
    const student = await login('student@aaacet.ac.in');
    const kitchen = await login('kitchen.oxford@aaacet.ac.in');
    const counter = await login('counter.oxford@aaacet.ac.in');
    const collector = await login('collect.oxford@aaacet.ac.in');
    const f = await food(G.oxford.id, 'Vada');
    await setQty(f.id, 10);

    const makeCollected = async () => {
      const o = (await student.post('/api/orders').send({
        canteenId: G.oxford.id,
        items: [{ foodItemId: f.id, quantity: 1 }],
        paymentMethod: 'CASH',
      })).body;
      await counter.post(`/api/orders/${o.id}/payment`).send({ status: 'PAID' });
      for (const s of ['ACCEPTED', 'PREPARING', 'READY']) {
        await kitchen.post(`/api/orders/${o.id}/status`).send({ status: s });
      }
      await collector.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: o.tokenCode });
      return o;
    };

    const o1 = await makeCollected();
    const before = await student.get(`/api/orders/${o1.id}`);
    expect(before.body.feedback).toBeNull();

    const fb1 = await student.post(`/api/orders/${o1.id}/feedback`).send({ rating: 5, comment: 'Tasty!' });
    expect(fb1.status).toBe(201);
    expect(fb1.body.feedback.rating).toBe(5);
    expect(fb1.body.feedback.comment).toBe('Tasty!');

    const after = await student.get(`/api/orders/${o1.id}`);
    expect(after.body.feedback).toMatchObject({ orderId: o1.id, rating: 5, comment: 'Tasty!' });

    const dup = await student.post(`/api/orders/${o1.id}/feedback`).send({ rating: 4, comment: 'Again' });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('DUPLICATE_FEEDBACK');

    // Concurrent double submit yields exactly one 201 and one 409
    const o2 = await makeCollected();
    const race = await Promise.all([
      student.post(`/api/orders/${o2.id}/feedback`).send({ rating: 5 }),
      student.post(`/api/orders/${o2.id}/feedback`).send({ rating: 4 }),
    ]);
    expect(race.filter((r) => r.status === 201)).toHaveLength(1);
    expect(race.filter((r) => r.status === 409 && r.body.code === 'DUPLICATE_FEEDBACK')).toHaveLength(1);
  });

  it('ignores guest fields on authenticated STUDENT/TEACHER orders', async () => {
    const student = await login('student@aaacet.ac.in');
    const f = await food(G.oxford.id, 'Chapati');
    await setQty(f.id, 10);

    const r = await student.post('/api/orders').send({
      canteenId: G.oxford.id,
      items: [{ foodItemId: f.id, quantity: 1 }],
      paymentMethod: 'CASH',
      guest: { name: 'Spoofed Name', phone: '9999999999' },
    });
    expect(r.status).toBe(201);
    expect(r.body.userId).toBeTruthy();
    expect(r.body.guestName).toBeNull();
    expect(r.body.guestPhone).toBeNull();
  });

  it('rejects orders when canteen is closed (isOpen = false)', async () => {
    const f = await food(G.oxford.id, 'Idli');
    await setQty(f.id, 10);
    await db.update(schema.canteens).set({ isOpen: false }).where(eq(schema.canteens.id, G.oxford.id));
    try {
      const r = await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 1 }]));
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('CANTEEN_CLOSED');
    } finally {
      await db.update(schema.canteens).set({ isOpen: true }).where(eq(schema.canteens.id, G.oxford.id));
    }
  });

  it('hides and rejects items when daily_menus.isPublished is false despite daily_menu_items existing', async () => {
    const f = await food(G.cambridge.id, 'Curd Rice');
    await db.update(schema.dailyMenus)
      .set({ isPublished: false })
      .where(and(eq(schema.dailyMenus.canteenId, G.cambridge.id), eq(schema.dailyMenus.menuDate, todayStr())));
    try {
      const menu = await request(app).get(`/api/canteens/${G.cambridge.id}/menu`);
      expect(menu.status).toBe(200);
      expect(menu.body.items).toHaveLength(0);

      const r = await request(app).post('/api/orders').send(body(G.cambridge.id, [{ foodItemId: f.id, quantity: 1 }]));
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('ITEM_UNAVAILABLE');
    } finally {
      await db.update(schema.dailyMenus)
        .set({ isPublished: true })
        .where(and(eq(schema.dailyMenus.canteenId, G.cambridge.id), eq(schema.dailyMenus.menuDate, todayStr())));
    }
  });

  it('assigns payments.isDemo accurately based on DEMO_PAYMENTS and Razorpay config', async () => {
    const f = await food(G.oxford.id, 'Tea');
    await setQty(f.id, 20);
    const prevDemo = process.env.DEMO_PAYMENTS;
    const prevKey = process.env.RAZORPAY_KEY_ID;
    const prevSec = process.env.RAZORPAY_KEY_SECRET;
    try {
      // Demo mode active, no Razorpay keys -> isDemo true
      delete process.env.RAZORPAY_KEY_ID;
      delete process.env.RAZORPAY_KEY_SECRET;
      process.env.DEMO_PAYMENTS = 'true';
      const oDemo = (await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 1 }], { paymentMethod: 'UPI' }))).body;
      expect(oDemo.payment.isDemo).toBe(true);

      // DEMO_PAYMENTS=false -> isDemo false
      process.env.DEMO_PAYMENTS = 'false';
      const oNoDemo = (await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 1 }], { paymentMethod: 'UPI' }))).body;
      expect(oNoDemo.payment.isDemo).toBe(false);

      // Razorpay Test Mode configured -> isDemo false even if DEMO_PAYMENTS=true
      process.env.DEMO_PAYMENTS = 'true';
      process.env.RAZORPAY_KEY_ID = 'rzp_test_placeholder_key';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_placeholder_secret';
      const oRzp = (await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 1 }], { paymentMethod: 'UPI' }))).body;
      expect(oRzp.payment.isDemo).toBe(false);
    } finally {
      if (prevDemo === undefined) delete process.env.DEMO_PAYMENTS; else process.env.DEMO_PAYMENTS = prevDemo;
      if (prevKey === undefined) delete process.env.RAZORPAY_KEY_ID; else process.env.RAZORPAY_KEY_ID = prevKey;
      if (prevSec === undefined) delete process.env.RAZORPAY_KEY_SECRET; else process.env.RAZORPAY_KEY_SECRET = prevSec;
    }
  });
});

describe('Task 7: order creation & payment idempotency concurrency', () => {
  it('handles concurrent duplicate POST /api/orders with same Idempotency-Key (1 order, 1 stock deduction, 1 reservation)', async () => {
    const f = await food(G.oxford.id, 'Idli');
    await setQty(f.id, 10);
    const key = `idem-conc-ord-${crypto.randomUUID()}`;
    const payload = body(G.oxford.id, [{ foodItemId: f.id, quantity: 2 }]);

    const results = await Promise.all(
      Array.from({ length: 5 }, () => request(app).post('/api/orders').set('idempotency-key', key).send(payload)),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const orderIds = new Set(results.map((r) => r.body.id));
    expect(orderIds.size).toBe(1);
    const [orderId] = [...orderIds];

    expect(await qty(f.id)).toBe(8);
    const idemRows = await db.select().from(schema.orderIdempotency).where(eq(schema.orderIdempotency.idempotencyKey, key));
    expect(idemRows).toHaveLength(1);
    expect(idemRows[0].orderId).toBe(orderId);
    const resRows = await db.select().from(schema.orderStockReservations).where(eq(schema.orderStockReservations.orderId, orderId));
    expect(resRows).toHaveLength(1);
  });

  it('handles concurrent duplicate counter-orders with recordPaid: true atomically and rolls back on DUPLICATE_PAYMENT_REF', async () => {
    const c = await login('counter.oxford@aaacet.ac.in');
    const f = await food(G.oxford.id, 'Tea');
    await setQty(f.id, 20);
    const key = `idem-conc-cnt-${crypto.randomUUID()}`;
    const ref = `CNT-CONC-${Date.now()}`;
    const payload = {
      items: [{ foodItemId: f.id, quantity: 2 }],
      paymentMethod: 'UPI',
      recordPaid: true,
      upiReference: ref,
    };

    const results = await Promise.all(
      Array.from({ length: 5 }, () => c.post(`/api/canteens/${G.oxford.id}/counter-orders`).set('idempotency-key', key).send(payload)),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const orderIds = new Set(results.map((r) => r.body.id));
    expect(orderIds.size).toBe(1);
    const [orderId] = [...orderIds];
    expect(results.every((r) => r.body.payment.status === 'PAID')).toBe(true);
    expect(await qty(f.id)).toBe(18);

    const usedTxs = await db.select().from(schema.stockTransactions)
      .where(and(eq(schema.stockTransactions.referenceId, orderId), eq(schema.stockTransactions.type, 'USED')));
    expect(usedTxs).toHaveLength(0); // Tea has no recipe ingredients; verify reservation committed once instead
    const resRows = await db.select().from(schema.orderStockReservations).where(eq(schema.orderStockReservations.orderId, orderId));
    expect(resRows).toHaveLength(1);
    expect(resRows[0].status).toBe('COMMITTED');

    // Duplicate upiReference on a new order rolls back order + order_idempotency + stock completely
    const badKey = `idem-bad-ref-${crypto.randomUUID()}`;
    const beforeQty = await qty(f.id);
    const beforeOrders = (await db.select().from(schema.orders)).length;
    const badRes = await c.post(`/api/canteens/${G.oxford.id}/counter-orders`)
      .set('idempotency-key', badKey)
      .send({ ...payload });
    expect(badRes.status).toBe(409);
    expect(badRes.body.code).toBe('DUPLICATE_PAYMENT_REF');
    expect(await qty(f.id)).toBe(beforeQty);
    expect((await db.select().from(schema.orders)).length).toBe(beforeOrders);
    const orphanIdem = await db.select().from(schema.orderIdempotency).where(eq(schema.orderIdempotency.idempotencyKey, badKey));
    expect(orphanIdem).toHaveLength(0);
  });

  it('rolls back Idempotency-Key on failed placeOrder so retrying after restock succeeds cleanly', async () => {
    const f = await food(G.oxford.id, 'Pongal');
    await setQty(f.id, 0);
    const key = `idem-retry-${crypto.randomUUID()}`;
    const payload = body(G.oxford.id, [{ foodItemId: f.id, quantity: 1 }]);

    const fail = await request(app).post('/api/orders').set('idempotency-key', key).send(payload);
    expect(fail.status).toBe(409);
    expect(fail.body.code).toBe('INSUFFICIENT_STOCK');

    const afterFail = await db.select().from(schema.orderIdempotency).where(eq(schema.orderIdempotency.idempotencyKey, key));
    expect(afterFail).toHaveLength(0);

    await setQty(f.id, 5);
    const retry = await request(app).post('/api/orders').set('idempotency-key', key).send(payload);
    expect(retry.status).toBe(201);
    expect(await qty(f.id)).toBe(4);
  });

  it('normalizes empty and whitespace-only UPI references to null without unique collision, preserving valid refs and max length', async () => {
    const c = await login('counter.oxford@aaacet.ac.in');
    const f = await food(G.oxford.id, 'Tea');
    await setQty(f.id, 20);

    // Two counter orders with "" and "   " should both persist gatewayRef = null without 409 collision
    const c1 = await c.post(`/api/canteens/${G.oxford.id}/counter-orders`).send({
      items: [{ foodItemId: f.id, quantity: 1 }],
      paymentMethod: 'UPI',
      recordPaid: true,
      upiReference: '',
    });
    expect(c1.status).toBe(201);
    expect(c1.body.payment.gatewayRef).toBeNull();

    const c2 = await c.post(`/api/canteens/${G.oxford.id}/counter-orders`).send({
      items: [{ foodItemId: f.id, quantity: 1 }],
      paymentMethod: 'UPI',
      recordPaid: true,
      upiReference: '   ',
    });
    expect(c2.status).toBe(201);
    expect(c2.body.payment.gatewayRef).toBeNull();

    // Valid reference is trimmed and preserved
    const validRef = `UPI-TRIM-${Date.now()}`;
    const c3 = await c.post(`/api/canteens/${G.oxford.id}/counter-orders`).send({
      items: [{ foodItemId: f.id, quantity: 1 }],
      paymentMethod: 'UPI',
      recordPaid: true,
      upiReference: `  ${validRef}  `,
    });
    expect(c3.status).toBe(201);
    expect(c3.body.payment.gatewayRef).toBe(validRef);

    // >60 chars still fails validation
    const tooLong = await c.post(`/api/canteens/${G.oxford.id}/counter-orders`).send({
      items: [{ foodItemId: f.id, quantity: 1 }],
      paymentMethod: 'UPI',
      recordPaid: true,
      upiReference: 'x'.repeat(61),
    });
    expect(tooLong.status).toBe(400);

    // Manual POST /orders/:id/payment also normalizes "" and "   " to null without colliding
    const m1 = (await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 1 }], { paymentMethod: 'UPI' }))).body;
    const m2 = (await request(app).post('/api/orders').send(body(G.oxford.id, [{ foodItemId: f.id, quantity: 1 }], { paymentMethod: 'UPI' }))).body;

    const p1 = await c.post(`/api/orders/${m1.id}/payment`).send({ status: 'PAID', reference: '' });
    expect(p1.status).toBe(200);
    expect(p1.body.payment.gatewayRef).toBeNull();

    const p2 = await c.post(`/api/orders/${m2.id}/payment`).send({ status: 'PAID', reference: '   ' });
    expect(p2.status).toBe(200);
    expect(p2.body.payment.gatewayRef).toBeNull();
  });
});