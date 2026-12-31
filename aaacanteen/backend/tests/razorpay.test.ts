import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { db, pool, schema } from '../src/db/index.js';
import { resetDatabase, runSeed } from '../src/seed.js';
import { todayStr } from '../src/lib/util.js';
import { app, login, ids, guest } from './helpers.js';
import * as realtime from '../src/realtime.js';

const TEST_KEY_ID = 'rzp_test_unit_placeholder';
const TEST_KEY_SECRET = 'test_secret_placeholder_for_unit_tests';
const TEST_WEBHOOK_SECRET = 'test_webhook_secret_placeholder_for_unit_tests';

const signPayment = (orderId: string, paymentId: string, secret = TEST_KEY_SECRET) =>
  crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');

const signWebhook = (raw: string, secret = TEST_WEBHOOK_SECRET) =>
  crypto.createHmac('sha256', secret).update(raw).digest('hex');

let G: Awaited<ReturnType<typeof ids>>;
let dailyMenuId = '';
let foodItem: typeof schema.foodItems.$inferSelect;
let ingredient: typeof schema.ingredients.$inferSelect;
let rzpCounter = 0;

function nextOrderId() {
  rzpCounter += 1;
  return `order_Test${String(rzpCounter).padStart(6, '0')}`;
}
function nextPaymentId() {
  rzpCounter += 1;
  return `pay_Test${String(rzpCounter).padStart(6, '0')}`;
}

async function createUpiOrder(opts: { qty?: number; asStudent?: boolean; paymentMethod?: 'UPI' | 'CASH' } = {}) {
  const qty = opts.qty ?? 2;
  const payload = {
    canteenId: G.oxford.id,
    items: [{ foodItemId: foodItem.id, quantity: qty }],
    paymentMethod: opts.paymentMethod ?? 'UPI',
    ...(opts.asStudent ? {} : { guest }),
  };
  const agent = opts.asStudent ? await login('student@aaacet.ac.in') : request(app);
  const res = await agent.post('/api/orders').send(payload);
  expect(res.status).toBe(201);
  return { order: res.body, agent };
}

function mockRazorpayFetch(handlers: {
  onCreateOrder?: (body: any) => Response | Promise<Response>;
  onFetchPayment?: (paymentId: string) => Response | Promise<Response>;
}) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === 'https://api.razorpay.com/v1/orders' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body || '{}'));
      if (handlers.onCreateOrder) return handlers.onCreateOrder(body);
      return new Response(
        JSON.stringify({ id: nextOrderId(), amount: body.amount, currency: body.currency, receipt: body.receipt, status: 'created' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    const match = url.match(/^https:\/\/api\.razorpay\.com\/v1\/payments\/([^/]+)$/);
    if (match && init?.method === 'GET' && handlers.onFetchPayment) {
      return handlers.onFetchPayment(decodeURIComponent(match[1]));
    }
    throw new Error(`Unexpected fetch call: ${init?.method} ${url}`);
  });
}

beforeAll(async () => {
  await resetDatabase();
  await runSeed();
  G = await ids();

  await db.insert(schema.dailyMenus).values({
    canteenId: G.oxford.id,
    menuDate: todayStr(),
    isPublished: true,
    publishedAt: new Date(),
  }).onConflictDoUpdate({
    target: [schema.dailyMenus.canteenId, schema.dailyMenus.menuDate],
    set: { isPublished: true, publishedAt: new Date() },
  });
  const [menu] = await db.select().from(schema.dailyMenus)
    .where(and(eq(schema.dailyMenus.canteenId, G.oxford.id), eq(schema.dailyMenus.menuDate, todayStr())));
  dailyMenuId = menu.id;

  const [f] = await db.insert(schema.foodItems).values({
    canteenId: G.oxford.id,
    name: 'Razorpay Test Dosa',
    price: '25.00',
    isPublished: true,
    availableQty: 50,
  }).returning();
  foodItem = f;

  await db.insert(schema.dailyMenuItems).values({
    dailyMenuId,
    foodItemId: f.id,
    quantity: 50,
  });

  const [ing] = await db.insert(schema.ingredients).values({
    canteenId: G.oxford.id,
    name: 'Razorpay Test Batter',
    unit: 'kg',
    currentQty: '20.000',
    minThreshold: '1.000',
  }).returning();
  ingredient = ing;

  await db.insert(schema.recipes).values({
    foodItemId: f.id,
    ingredientId: ing.id,
    qtyPerServing: '0.250',
  });
});

beforeEach(() => {
  process.env.RAZORPAY_KEY_ID = TEST_KEY_ID;
  process.env.RAZORPAY_KEY_SECRET = TEST_KEY_SECRET;
  process.env.RAZORPAY_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.RAZORPAY_KEY_ID;
  delete process.env.RAZORPAY_KEY_SECRET;
  delete process.env.RAZORPAY_WEBHOOK_SECRET;
});

afterAll(async () => {
  if (dailyMenuId && foodItem) {
    await db.delete(schema.dailyMenuItems)
      .where(and(eq(schema.dailyMenuItems.dailyMenuId, dailyMenuId), eq(schema.dailyMenuItems.foodItemId, foodItem.id)));
  }
  await pool.end();
});

const getFoodQty = async () =>
  (await db.select().from(schema.foodItems).where(eq(schema.foodItems.id, foodItem.id)))[0].availableQty;
const getIngQty = async () =>
  Number((await db.select().from(schema.ingredients).where(eq(schema.ingredients.id, ingredient.id)))[0].currentQty);
const getPayment = async (orderId: string) =>
  (await db.select().from(schema.payments).where(eq(schema.payments.orderId, orderId)))[0];
const getReservation = async (orderId: string) =>
  (await db.select().from(schema.orderStockReservations).where(eq(schema.orderStockReservations.orderId, orderId)))[0];

describe('Razorpay Test Mode UPI integration', () => {
  it('returns 503 when credentials are missing, 501 when webhook secret is missing, and blocks live keys', async () => {
    const { order } = await createUpiOrder({ asStudent: true });
    const student = await login('student@aaacet.ac.in');

    delete process.env.RAZORPAY_KEY_ID;
    const unconfigured = await student.post(`/api/orders/${order.id}/payments/razorpay`).send({});
    expect(unconfigured.status).toBe(503);
    expect(unconfigured.body.code).toBe('RAZORPAY_NOT_CONFIGURED');

    process.env.RAZORPAY_KEY_ID = 'rzp_live_forbidden_example';
    const liveKey = await student.post(`/api/orders/${order.id}/payments/razorpay`).send({});
    expect(liveKey.status).toBe(400);
    expect(liveKey.body.code).toBe('LIVE_KEY_FORBIDDEN');

    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    const webhookOff = await request(app).post('/api/payments/razorpay/webhook').send({});
    expect(webhookOff.status).toBe(501);
  });

  it('initiates a Razorpay order for a guest UPI order idempotently and never leaks secrets', async () => {
    const { order } = await createUpiOrder({ qty: 2 });
    const fetchSpy = mockRazorpayFetch({});

    // Unauthorized caller cannot initiate
    const denied = await request(app).post(`/api/orders/${order.id}/payments/razorpay`).send({});
    expect(denied.status).toBe(403);

    const first = await request(app)
      .post(`/api/orders/${order.id}/payments/razorpay`)
      .send({ phone: guest.phone });
    expect(first.status).toBe(201);
    expect(first.body.provider).toBe('RAZORPAY');
    expect(first.body.keyId).toBe(TEST_KEY_ID);
    expect(first.body.razorpayOrderId).toMatch(/^order_/);
    expect(first.body.amount).toBe(5000);
    expect(first.body.currency).toBe('INR');
    expect(first.body.isDemo).toBe(false);
    expect(first.body.reused).toBe(false);
    expect(JSON.stringify(first.body)).not.toContain(TEST_KEY_SECRET);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const p = await getPayment(order.id);
    expect(p.gatewayRef).toBe(first.body.razorpayOrderId);
    expect(p.isDemo).toBe(false);
    expect(p.status).toBe('PENDING');

    // Duplicate initiation reuses existing Razorpay order without calling API again
    const second = await request(app)
      .post(`/api/orders/${order.id}/payments/razorpay`)
      .send({ phone: guest.phone });
    expect(second.status).toBe(200);
    expect(second.body.reused).toBe(true);
    expect(second.body.razorpayOrderId).toBe(first.body.razorpayOrderId);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('rejects initiation for CASH orders', async () => {
    const { order, agent } = await createUpiOrder({ asStudent: true, paymentMethod: 'CASH' });
    const res = await agent.post(`/api/orders/${order.id}/payments/razorpay`).send({});
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('NOT_UPI_ORDER');
  });

  it('rejects invalid signature, mismatched order ID, and mismatched amount during verify', async () => {
    const { order, agent } = await createUpiOrder({ asStudent: true, qty: 2 });
    const rzpOrderId = nextOrderId();
    const rzpPaymentId = nextPaymentId();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderId, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
      onFetchPayment: () =>
        new Response(JSON.stringify({ id: rzpPaymentId, order_id: rzpOrderId, amount: 4900, currency: 'INR', status: 'captured' }), { status: 200 }),
    });

    const init = await agent.post(`/api/orders/${order.id}/payments/razorpay`).send({});
    expect(init.status).toBe(201);

    // Invalid signature
    const badSig = await agent.post(`/api/orders/${order.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderId,
      razorpay_payment_id: rzpPaymentId,
      razorpay_signature: '0'.repeat(64),
    });
    expect(badSig.status).toBe(401);
    expect(badSig.body.code).toBe('INVALID_SIGNATURE');

    // Mismatched order ID (with valid signature for that wrong order ID)
    const wrongOrderId = nextOrderId();
    const mismatchOrder = await agent.post(`/api/orders/${order.id}/payments/razorpay/verify`).send({
      razorpay_order_id: wrongOrderId,
      razorpay_payment_id: rzpPaymentId,
      razorpay_signature: signPayment(wrongOrderId, rzpPaymentId),
    });
    expect(mismatchOrder.status).toBe(400);
    expect(mismatchOrder.body.code).toBe('ORDER_MISMATCH');

    // Mismatched amount returned by Razorpay API (4900 vs 5000)
    const mismatchAmt = await agent.post(`/api/orders/${order.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderId,
      razorpay_payment_id: rzpPaymentId,
      razorpay_signature: signPayment(rzpOrderId, rzpPaymentId),
    });
    expect(mismatchAmt.status).toBe(400);
    expect(mismatchAmt.body.code).toBe('AMOUNT_MISMATCH');

    expect((await getPayment(order.id)).status).toBe('PENDING');
    expect((await getReservation(order.id)).status).toBe('ACTIVE');
  });

  it('verifies a captured payment, commits stock once, handles duplicates, blocks conflicting/cross-order reuse', async () => {
    const { order, agent } = await createUpiOrder({ asStudent: true, qty: 2 });
    const rzpOrderId = nextOrderId();
    const rzpPaymentId = nextPaymentId();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderId, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
      onFetchPayment: () =>
        new Response(JSON.stringify({ id: rzpPaymentId, order_id: rzpOrderId, amount: 5000, currency: 'INR', status: 'captured', method: 'upi' }), { status: 200 }),
    });

    await agent.post(`/api/orders/${order.id}/payments/razorpay`).send({});
    const validSig = signPayment(rzpOrderId, rzpPaymentId);

    const ok = await agent.post(`/api/orders/${order.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderId,
      razorpay_payment_id: rzpPaymentId,
      razorpay_signature: validSig,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.duplicate).toBe(false);
    expect(ok.body.status).toBe('PAID');

    const p = await getPayment(order.id);
    expect(p.status).toBe('PAID');
    expect(p.isDemo).toBe(false);
    expect(p.gatewayRef).toBe(rzpPaymentId);
    expect(p.paidAt).toBeTruthy();
    expect((await getReservation(order.id)).status).toBe('COMMITTED');

    const auditRows = await db.select().from(schema.auditLogs)
      .where(and(eq(schema.auditLogs.entityId, order.id), eq(schema.auditLogs.action, 'RAZORPAY_PAYMENT_PAID')));
    expect(auditRows).toHaveLength(1);

    // Duplicate verify replay is idempotent
    const dup = await agent.post(`/api/orders/${order.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderId,
      razorpay_payment_id: rzpPaymentId,
      razorpay_signature: validSig,
    });
    expect(dup.status).toBe(200);
    expect(dup.body.duplicate).toBe(true);

    const usedTxs = await db.select().from(schema.stockTransactions)
      .where(and(eq(schema.stockTransactions.referenceId, order.id), eq(schema.stockTransactions.type, 'USED')));
    expect(usedTxs).toHaveLength(1);

    // Conflicting payment ID on same order is rejected
    const otherPayId = nextPaymentId();
    const conflictRes = await agent.post(`/api/orders/${order.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderId,
      razorpay_payment_id: otherPayId,
      razorpay_signature: signPayment(rzpOrderId, otherPayId),
    });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.code).toBe('PAYMENT_FINAL');

    // Webhook replay after verify is also idempotent (duplicate: true)
    const hookRaw = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: rzpPaymentId,
            order_id: rzpOrderId,
            amount: 5000,
            currency: 'INR',
            status: 'captured',
          },
        },
      },
    });
    const hookAfterVerify = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(hookRaw))
      .send(hookRaw);
    expect(hookAfterVerify.status).toBe(200);
    expect(hookAfterVerify.body.duplicate).toBe(true);

    // Cross-order replay of the same razorpay_payment_id is blocked
    const secondOrder = await createUpiOrder({ asStudent: true, qty: 1 });
    const rzpOrderId2 = nextOrderId();
    vi.restoreAllMocks();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderId2, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
      onFetchPayment: () =>
        new Response(JSON.stringify({ id: rzpPaymentId, order_id: rzpOrderId2, amount: 2500, currency: 'INR', status: 'captured' }), { status: 200 }),
    });
    await secondOrder.agent.post(`/api/orders/${secondOrder.order.id}/payments/razorpay`).send({});
    const replayOtherOrder = await secondOrder.agent.post(`/api/orders/${secondOrder.order.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderId2,
      razorpay_payment_id: rzpPaymentId,
      razorpay_signature: signPayment(rzpOrderId2, rzpPaymentId),
    });
    expect(replayOtherOrder.status).toBe(409);
    expect(replayOtherOrder.body.code).toBe('DUPLICATE_PAYMENT_REF');
  });

  it('handles failed payment verification by releasing food and ingredient stock', async () => {
    const beforeFood = await getFoodQty();
    const beforeIng = await getIngQty();
    const { order, agent } = await createUpiOrder({ asStudent: true, qty: 2 });
    expect(await getFoodQty()).toBe(beforeFood - 2);
    expect(await getIngQty()).toBe(beforeIng - 0.5);

    const rzpOrderId = nextOrderId();
    const rzpPaymentId = nextPaymentId();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderId, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
      onFetchPayment: () =>
        new Response(JSON.stringify({ id: rzpPaymentId, order_id: rzpOrderId, amount: 5000, currency: 'INR', status: 'failed' }), { status: 200 }),
    });

    await agent.post(`/api/orders/${order.id}/payments/razorpay`).send({});
    const res = await agent.post(`/api/orders/${order.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderId,
      razorpay_payment_id: rzpPaymentId,
      razorpay_signature: signPayment(rzpOrderId, rzpPaymentId),
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('FAILED');
    expect((await getPayment(order.id)).status).toBe('FAILED');
    expect((await getReservation(order.id)).status).toBe('RELEASED');
    expect(await getFoodQty()).toBe(beforeFood);
    expect(await getIngQty()).toBe(beforeIng);
  });

  it('validates webhook signatures, malformed JSON, ignored events, and amount mismatches', async () => {
    const badRaw = '{"event":"payment.captured"}';
    const badSig = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', 'deadbeef')
      .send(badRaw);
    expect(badSig.status).toBe(401);
    expect(badSig.body.code).toBe('BAD_SIGNATURE');

    const malformed = '{not-json';
    const malformedRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(malformed))
      .send(malformed);
    expect(malformedRes.status).toBe(400);
    expect(malformedRes.body.code).toBe('INVALID_JSON');

    const ignoredRaw = JSON.stringify({ event: 'order.paid', payload: {} });
    const ignoredRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(ignoredRaw))
      .send(ignoredRaw);
    expect(ignoredRes.status).toBe(200);
    expect(ignoredRes.body.ignored).toBe(true);

    const { order, agent } = await createUpiOrder({ asStudent: true, qty: 2 });
    const rzpOrderId = nextOrderId();
    const rzpPaymentId = nextPaymentId();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderId, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
    });
    await agent.post(`/api/orders/${order.id}/payments/razorpay`).send({});

    const wrongAmtRaw = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: rzpPaymentId, order_id: rzpOrderId, amount: 100, currency: 'INR', status: 'captured' },
        },
      },
    });
    const wrongAmtRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(wrongAmtRaw))
      .send(wrongAmtRaw);
    expect(wrongAmtRes.status).toBe(400);
    expect(wrongAmtRes.body.code).toBe('AMOUNT_MISMATCH');
    expect((await getPayment(order.id)).status).toBe('PENDING');
  });

  it('processes payment.captured webhook, ignores duplicates, and rejects conflicting webhook', async () => {
    const { order, agent } = await createUpiOrder({ asStudent: true, qty: 2 });
    const rzpOrderId = nextOrderId();
    const rzpPaymentId = nextPaymentId();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderId, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
    });
    await agent.post(`/api/orders/${order.id}/payments/razorpay`).send({});

    const raw = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: rzpPaymentId, order_id: rzpOrderId, amount: 5000, currency: 'INR', status: 'captured' },
        },
      },
    });
    const first = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(raw))
      .send(raw);
    expect(first.status).toBe(200);
    expect(first.body.duplicate).toBe(false);
    expect((await getPayment(order.id)).status).toBe('PAID');
    expect((await getPayment(order.id)).gatewayRef).toBe(rzpPaymentId);
    expect((await getReservation(order.id)).status).toBe('COMMITTED');

    const dup = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(raw))
      .send(raw);
    expect(dup.status).toBe(200);
    expect(dup.body.duplicate).toBe(true);

    const conflictRaw = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: { id: rzpPaymentId, order_id: rzpOrderId, amount: 5000, currency: 'INR', status: 'failed' },
        },
      },
    });
    const conflictRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(conflictRaw))
      .send(conflictRaw);
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.code).toBe('PAYMENT_FINAL');
  });

  it('processes payment.failed webhook by releasing food and ingredient stock', async () => {
    const beforeFood = await getFoodQty();
    const beforeIng = await getIngQty();
    const { order, agent } = await createUpiOrder({ asStudent: true, qty: 2 });
    const rzpOrderId = nextOrderId();
    const rzpPaymentId = nextPaymentId();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderId, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
    });
    await agent.post(`/api/orders/${order.id}/payments/razorpay`).send({});

    const raw = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: { id: rzpPaymentId, order_id: rzpOrderId, amount: 5000, currency: 'INR', status: 'failed' },
        },
      },
    });
    const res = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(raw))
      .send(raw);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('FAILED');
    expect((await getPayment(order.id)).status).toBe('FAILED');
    expect((await getReservation(order.id)).status).toBe('RELEASED');
    expect(await getFoodQty()).toBe(beforeFood);
    expect(await getIngQty()).toBe(beforeIng);
  });

  it('enforces DB-level unique partial index on non-null gateway_ref across orders', async () => {
    const o1 = await createUpiOrder({ asStudent: true, qty: 1 });
    const o2 = await createUpiOrder({ asStudent: true, qty: 1 });
    const ref = nextPaymentId();

    await db.update(schema.payments).set({ gatewayRef: ref }).where(eq(schema.payments.orderId, o1.order.id));
    await expect(
      db.update(schema.payments).set({ gatewayRef: ref }).where(eq(schema.payments.orderId, o2.order.id)),
    ).rejects.toSatisfy((err: any) => (err?.code ?? err?.cause?.code) === '23505');
  });

  it('handles late captured webhook after reservation expiry by recording REFUND_REQUIRED, audit log, and notification', async () => {
    const { order, agent } = await createUpiOrder({ asStudent: true, qty: 2 });
    const rzpOrderId = nextOrderId();
    const rzpPaymentId = nextPaymentId();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderId, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
    });
    await agent.post(`/api/orders/${order.id}/payments/razorpay`).send({});

    // Simulate reservation expiry worker having released stock before bank captured UPI payment
    await db.update(schema.orderStockReservations)
      .set({ status: 'RELEASED', expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.orderStockReservations.orderId, order.id));

    const raw = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: rzpPaymentId, order_id: rzpOrderId, amount: 5000, currency: 'INR', status: 'captured' },
        },
      },
    });
    const res = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(raw))
      .send(raw);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('REFUND_REQUIRED');
    expect(res.body.refundRequired).toBe(true);
    expect(res.body.duplicate).toBe(false);

    const p = await getPayment(order.id);
    expect(p.status).toBe('REFUND_REQUIRED');
    expect(p.gatewayRef).toBe(rzpPaymentId);
    expect(p.paidAt).toBeTruthy();

    const auditRows = await db.select().from(schema.auditLogs)
      .where(and(eq(schema.auditLogs.entityId, order.id), eq(schema.auditLogs.action, 'RAZORPAY_PAYMENT_RECONCILIATION_REQUIRED')));
    expect(auditRows).toHaveLength(1);

    const notifs = await db.select().from(schema.notifications)
      .where(and(eq(schema.notifications.canteenId, G.oxford.id), eq(schema.notifications.kind, 'PAYMENT_RECONCILIATION')));
    expect(notifs.some((n) => n.body.includes(rzpPaymentId))).toBe(true);

    // Order must not be collectible when status is REFUND_REQUIRED
    const collector = await login('collect.oxford@aaacet.ac.in');
    const kitchen = await login('kitchen.oxford@aaacet.ac.in');
    for (const s of ['ACCEPTED', 'PREPARING', 'READY']) {
      await kitchen.post(`/api/orders/${order.id}/status`).send({ status: s });
    }
    const collectRes = await collector.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: order.tokenCode });
    expect(collectRes.status).toBe(422);
    expect(collectRes.body.result).toBe('PAYMENT_PENDING');

    // Duplicate webhook replay is idempotent
    const dup = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(raw))
      .send(raw);
    expect(dup.status).toBe(200);
    expect(dup.body.duplicate).toBe(true);
    expect(dup.body.status).toBe('REFUND_REQUIRED');
  });

  it('prevents demo-pay from overwriting an initiated Razorpay payment', async () => {
    const { order, agent } = await createUpiOrder({ asStudent: true, qty: 1 });
    mockRazorpayFetch({});
    const init = await agent.post(`/api/orders/${order.id}/payments/razorpay`).send({});
    expect(init.status).toBe(201);

    const demo = await agent.post(`/api/orders/${order.id}/demo-pay`).send({});
    expect(demo.status).toBe(409);
    expect(demo.body.code).toBe('RAZORPAY_PAYMENT_ACTIVE');

    const p = await getPayment(order.id);
    expect(p.status).toBe('PENDING');
    expect(p.gatewayRef).toBe(init.body.razorpayOrderId);
  });

  it('handles Razorpay API timeout and network errors safely', async () => {
    const { order, agent } = await createUpiOrder({ asStudent: true, qty: 1 });
    mockRazorpayFetch({
      onCreateOrder: () => {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        return Promise.reject(err);
      },
    });
    const timeoutRes = await agent.post(`/api/orders/${order.id}/payments/razorpay`).send({});
    expect(timeoutRes.status).toBe(504);
    expect(timeoutRes.body.code).toBe('RAZORPAY_TIMEOUT');

    vi.restoreAllMocks();
    mockRazorpayFetch({
      onCreateOrder: () => Promise.reject(new Error('ECONNRESET')),
    });
    const netRes = await agent.post(`/api/orders/${order.id}/payments/razorpay`).send({});
    expect(netRes.status).toBe(502);
    expect(netRes.body.code).toBe('RAZORPAY_UNAVAILABLE');

    vi.restoreAllMocks();
    mockRazorpayFetch({
      onCreateOrder: () => new Response('not-json', { status: 200 }),
    });
    const badJsonRes = await agent.post(`/api/orders/${order.id}/payments/razorpay`).send({});
    expect(badJsonRes.status).toBe(502);
    expect(badJsonRes.body.code).toBe('RAZORPAY_INVALID_RESPONSE');
  });

  it('serializes concurrent payment initiation so only one Razorpay order is created', async () => {
    const { order, agent } = await createUpiOrder({ asStudent: true, qty: 1 });
    let createCalls = 0;
    const sharedOrderId = nextOrderId();
    mockRazorpayFetch({
      onCreateOrder: async (body) => {
        createCalls += 1;
        await new Promise((r) => setTimeout(r, 40));
        return new Response(
          JSON.stringify({ id: sharedOrderId, amount: body.amount, currency: 'INR', status: 'created' }),
          { status: 200 },
        );
      },
    });

    const results = await Promise.all(
      Array.from({ length: 5 }, () => agent.post(`/api/orders/${order.id}/payments/razorpay`).send({})),
    );
    expect(createCalls).toBe(1);
    expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    expect(results.every((r) => r.body.razorpayOrderId === sharedOrderId)).toBe(true);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.body.reused === true)).toHaveLength(4);
  });

  it('restricts staff payment initiation and verification to billing staff only', async () => {
    const { order } = await createUpiOrder({ asStudent: true, qty: 1 });
    const rzpOrderId = nextOrderId();
    const rzpPaymentId = nextPaymentId();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderId, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
      onFetchPayment: () =>
        new Response(JSON.stringify({ id: rzpPaymentId, order_id: rzpOrderId, amount: 2500, currency: 'INR', status: 'captured' }), { status: 200 }),
    });

    const kitchen = await login('kitchen.oxford@aaacet.ac.in');
    const collector = await login('collect.oxford@aaacet.ac.in');
    const cashier = await login('counter.oxford@aaacet.ac.in');

    expect((await kitchen.post(`/api/orders/${order.id}/payments/razorpay`).send({})).status).toBe(403);
    expect((await collector.post(`/api/orders/${order.id}/payments/razorpay`).send({})).status).toBe(403);
    expect((await kitchen.post(`/api/orders/${order.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderId, razorpay_payment_id: rzpPaymentId, razorpay_signature: signPayment(rzpOrderId, rzpPaymentId),
    })).status).toBe(403);

    const init = await cashier.post(`/api/orders/${order.id}/payments/razorpay`).send({});
    expect(init.status).toBe(201);
    const verify = await cashier.post(`/api/orders/${order.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderId, razorpay_payment_id: rzpPaymentId, razorpay_signature: signPayment(rzpOrderId, rzpPaymentId),
    });
    expect(verify.status).toBe(200);
    expect(verify.body.status).toBe('PAID');
  });

  it('handles Razorpay webhook trailing slash with raw-body HMAC verification', async () => {
    const { order, agent } = await createUpiOrder({ asStudent: true, qty: 1 });
    const rzpOrderId = nextOrderId();
    const rzpPaymentId = nextPaymentId();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderId, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
    });
    await agent.post(`/api/orders/${order.id}/payments/razorpay`).send({});

    const raw = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: rzpPaymentId, order_id: rzpOrderId, amount: 2500, currency: 'INR', status: 'captured' },
        },
      },
    });
    const res = await request(app)
      .post('/api/payments/razorpay/webhook/')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(raw))
      .send(raw);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('PAID');
    expect((await getPayment(order.id)).status).toBe('PAID');
  });

  it('blocks manual payment override on an active Razorpay order (409 RAZORPAY_PAYMENT_ACTIVE)', async () => {
    const { order, agent } = await createUpiOrder({ asStudent: true, qty: 1 });
    mockRazorpayFetch({});
    const init = await agent.post(`/api/orders/${order.id}/payments/razorpay`).send({});
    expect(init.status).toBe(201);

    const cashier = await login('counter.oxford@aaacet.ac.in');
    const override = await cashier.post(`/api/orders/${order.id}/payment`).send({ status: 'PAID', reference: 'MANUAL-123' });
    expect(override.status).toBe(409);
    expect(override.body.code).toBe('RAZORPAY_PAYMENT_ACTIVE');
    expect((await getPayment(order.id)).gatewayRef).toBe(init.body.razorpayOrderId);
  });

  it('records REFUND_REQUIRED on late manual PAID after reservation expiry and notifies canteen+user', async () => {
    const { order } = await createUpiOrder({ asStudent: true, qty: 1 });
    const cashier = await login('counter.oxford@aaacet.ac.in');
    await db.update(schema.orderStockReservations)
      .set({ status: 'RELEASED', expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.orderStockReservations.orderId, order.id));

    const emitUserSpy = vi.spyOn(realtime, 'emitToUser');
    const emitCanteenSpy = vi.spyOn(realtime, 'emitToCanteen');
    try {
      const ref = `MANREF-${Date.now()}`;
      const r = await cashier.post(`/api/orders/${order.id}/payment`).send({ status: 'PAID', reference: ref });
      expect(r.status).toBe(200);
      expect(r.body.payment.status).toBe('REFUND_REQUIRED');
      expect(r.body.payment.gatewayRef).toBe(ref);
      expect(r.body.payment.recordedById).toBeTruthy();

      const auditRows = await db.select().from(schema.auditLogs)
        .where(and(eq(schema.auditLogs.entityId, order.id), eq(schema.auditLogs.action, 'PAYMENT_RECONCILIATION_REQUIRED')));
      expect(auditRows).toHaveLength(1);
      expect(emitCanteenSpy).toHaveBeenCalledWith(G.oxford.id, 'order:update', expect.objectContaining({ orderId: order.id, payment: 'REFUND_REQUIRED', refundRequired: true }));
      expect(emitUserSpy).toHaveBeenCalledWith(order.userId, 'order:update', expect.objectContaining({ orderId: order.id, payment: 'REFUND_REQUIRED', refundRequired: true }));
    } finally {
      emitUserSpy.mockRestore();
      emitCanteenSpy.mockRestore();
    }
  });

  it('maps duplicate gatewayRef (23505) to 409 DUPLICATE_PAYMENT_REF on manual and counter-order routes', async () => {
    const cashier = await login('counter.oxford@aaacet.ac.in');
    const dupRef = `DUPREF-${Date.now()}`;

    const c1 = await cashier.post(`/api/canteens/${G.oxford.id}/counter-orders`).send({
      items: [{ foodItemId: foodItem.id, quantity: 1 }],
      paymentMethod: 'UPI',
      recordPaid: true,
      upiReference: dupRef,
    });
    expect(c1.status).toBe(201);

    const c2 = await cashier.post(`/api/canteens/${G.oxford.id}/counter-orders`).send({
      items: [{ foodItemId: foodItem.id, quantity: 1 }],
      paymentMethod: 'UPI',
      recordPaid: true,
      upiReference: dupRef,
    });
    expect(c2.status).toBe(409);
    expect(c2.body.code).toBe('DUPLICATE_PAYMENT_REF');

    const { order } = await createUpiOrder({ asStudent: true, qty: 1 });
    const manualDup = await cashier.post(`/api/orders/${order.id}/payment`).send({ status: 'PAID', reference: dupRef });
    expect(manualDup.status).toBe(409);
    expect(manualDup.body.code).toBe('DUPLICATE_PAYMENT_REF');
  });

  it('hardens legacy POST /payments/upi/webhook (JSON, paise, Razorpay guard, duplicate ref, REFUND_REQUIRED, emitToUser)', async () => {
    const prevSecret = process.env.UPI_WEBHOOK_SECRET;
    process.env.UPI_WEBHOOK_SECRET = 'legacy-test-secret';
    const signLegacy = (raw: string) => crypto.createHmac('sha256', 'legacy-test-secret').update(raw).digest('hex');

    const emitUserSpy = vi.spyOn(realtime, 'emitToUser');
    try {
      // Malformed JSON -> 400 INVALID_JSON
      const badJson = '{broken';
      const rBadJson = await request(app)
        .post('/api/payments/upi/webhook')
        .set('content-type', 'application/json')
        .set('x-signature', signLegacy(badJson))
        .send(badJson);
      expect(rBadJson.status).toBe(400);
      expect(rBadJson.body.code).toBe('INVALID_JSON');

      // Active Razorpay order cannot be overwritten by legacy webhook
      const { order: rzpOrd, agent } = await createUpiOrder({ asStudent: true, qty: 1 });
      mockRazorpayFetch({});
      await agent.post(`/api/orders/${rzpOrd.id}/payments/razorpay`).send({});
      const rzpHook = JSON.stringify({ orderNo: rzpOrd.orderNo, gatewayRef: `LEG-RZP-${Date.now()}`, status: 'PAID', amount: rzpOrd.total });
      const rBlocked = await request(app)
        .post('/api/payments/upi/webhook')
        .set('content-type', 'application/json')
        .set('x-signature', signLegacy(rzpHook))
        .send(rzpHook);
      expect(rBlocked.status).toBe(409);
      expect(rBlocked.body.code).toBe('RAZORPAY_PAYMENT_ACTIVE');

      // Amount mismatch -> 400
      const { order: lateOrd } = await createUpiOrder({ asStudent: true, qty: 2 });
      const mismatchRaw = JSON.stringify({ orderNo: lateOrd.orderNo, gatewayRef: `LEG-MISMATCH-${Date.now()}`, status: 'PAID', amount: '49.99' });
      const rMismatch = await request(app)
        .post('/api/payments/upi/webhook')
        .set('content-type', 'application/json')
        .set('x-signature', signLegacy(mismatchRaw))
        .send(mismatchRaw);
      expect(rMismatch.status).toBe(400);

      // Late PAID after reservation expiry -> REFUND_REQUIRED + idempotent replay + emitToUser
      await db.update(schema.orderStockReservations)
        .set({ status: 'RELEASED', expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(schema.orderStockReservations.orderId, lateOrd.id));
      const legRef = `LEG-LATE-${Date.now()}`;
      const lateRaw = JSON.stringify({ orderNo: lateOrd.orderNo, gatewayRef: legRef, status: 'PAID', amount: lateOrd.total });
      const rLate = await request(app)
        .post('/api/payments/upi/webhook')
        .set('content-type', 'application/json')
        .set('x-signature', signLegacy(lateRaw))
        .send(lateRaw);
      expect(rLate.status).toBe(200);
      expect(rLate.body.status).toBe('REFUND_REQUIRED');
      expect(rLate.body.refundRequired).toBe(true);
      expect(emitUserSpy).toHaveBeenCalledWith(lateOrd.userId, 'order:update', expect.objectContaining({ orderId: lateOrd.id, payment: 'REFUND_REQUIRED' }));

      const rReplay = await request(app)
        .post('/api/payments/upi/webhook')
        .set('content-type', 'application/json')
        .set('x-signature', signLegacy(lateRaw))
        .send(lateRaw);
      expect(rReplay.status).toBe(200);
      expect(rReplay.body.duplicate).toBe(true);
      expect(rReplay.body.status).toBe('REFUND_REQUIRED');

      // Duplicate gatewayRef on another order -> 409 DUPLICATE_PAYMENT_REF
      const { order: otherOrd } = await createUpiOrder({ asStudent: true, qty: 2 });
      const dupRaw = JSON.stringify({ orderNo: otherOrd.orderNo, gatewayRef: legRef, status: 'PAID', amount: otherOrd.total });
      const rDup = await request(app)
        .post('/api/payments/upi/webhook')
        .set('content-type', 'application/json')
        .set('x-signature', signLegacy(dupRaw))
        .send(dupRaw);
      expect(rDup.status).toBe(409);
      expect(rDup.body.code).toBe('DUPLICATE_PAYMENT_REF');
    } finally {
      emitUserSpy.mockRestore();
      if (prevSecret === undefined) delete process.env.UPI_WEBHOOK_SECRET;
      else process.env.UPI_WEBHOOK_SECRET = prevSecret;
    }
  });

  it('handles verify REFUND_REQUIRED after expiry, failed webhook when already RELEASED, non-INR currency, and non-final status', async () => {
    // 1) verify hitting REFUND_REQUIRED after reservation expiry
    const { order: lateOrd, agent } = await createUpiOrder({ asStudent: true, qty: 2 });
    const rzpOrderId = nextOrderId();
    const rzpPaymentId = nextPaymentId();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderId, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
      onFetchPayment: () =>
        new Response(JSON.stringify({ id: rzpPaymentId, order_id: rzpOrderId, amount: 5000, currency: 'INR', status: 'captured' }), { status: 200 }),
    });
    await agent.post(`/api/orders/${lateOrd.id}/payments/razorpay`).send({});
    await db.update(schema.orderStockReservations)
      .set({ status: 'RELEASED', expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.orderStockReservations.orderId, lateOrd.id));

    const vLate = await agent.post(`/api/orders/${lateOrd.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderId,
      razorpay_payment_id: rzpPaymentId,
      razorpay_signature: signPayment(rzpOrderId, rzpPaymentId),
    });
    expect(vLate.status).toBe(200);
    expect(vLate.body.status).toBe('REFUND_REQUIRED');
    expect(vLate.body.refundRequired).toBe(true);
    expect((await getPayment(lateOrd.id)).status).toBe('REFUND_REQUIRED');

    // 2) payment.failed webhook when reservation is already RELEASED
    const { order: relOrd, agent: relAgent } = await createUpiOrder({ asStudent: true, qty: 1 });
    const relOrderId = nextOrderId();
    const relPayId = nextPaymentId();
    vi.restoreAllMocks();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: relOrderId, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
    });
    await relAgent.post(`/api/orders/${relOrd.id}/payments/razorpay`).send({});
    await db.update(schema.orderStockReservations)
      .set({ status: 'RELEASED', expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.orderStockReservations.orderId, relOrd.id));

    const failRaw = JSON.stringify({
      event: 'payment.failed',
      payload: { payment: { entity: { id: relPayId, order_id: relOrderId, amount: 2500, currency: 'INR', status: 'failed' } } },
    });
    const failRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(failRaw))
      .send(failRaw);
    expect(failRes.status).toBe(200);
    expect(failRes.body.status).toBe('FAILED');
    expect((await getPayment(relOrd.id)).status).toBe('FAILED');

    // 3) non-INR currency mismatch on webhook and verify
    const usdRaw = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: nextPaymentId(), order_id: nextOrderId(), amount: 2500, currency: 'USD', status: 'captured' } } },
    });
    const usdHook = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(usdRaw))
      .send(usdRaw);
    expect(usdHook.status).toBe(400);
    expect(usdHook.body.code).toBe('CURRENCY_MISMATCH');

    const { order: edgeOrd, agent: edgeAgent } = await createUpiOrder({ asStudent: true, qty: 1 });
    const edgeOrderId = nextOrderId();
    const edgePayId = nextPaymentId();
    vi.restoreAllMocks();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: edgeOrderId, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
      onFetchPayment: () =>
        new Response(JSON.stringify({ id: edgePayId, order_id: edgeOrderId, amount: 2500, currency: 'USD', status: 'captured' }), { status: 200 }),
    });
    await edgeAgent.post(`/api/orders/${edgeOrd.id}/payments/razorpay`).send({});
    const usdVerify = await edgeAgent.post(`/api/orders/${edgeOrd.id}/payments/razorpay/verify`).send({
      razorpay_order_id: edgeOrderId,
      razorpay_payment_id: edgePayId,
      razorpay_signature: signPayment(edgeOrderId, edgePayId),
    });
    expect(usdVerify.status).toBe(400);
    expect(usdVerify.body.code).toBe('CURRENCY_MISMATCH');

    // 4) non-final payment status (authorized) -> 409 PAYMENT_NOT_FINAL
    vi.restoreAllMocks();
    mockRazorpayFetch({
      onFetchPayment: () =>
        new Response(JSON.stringify({ id: edgePayId, order_id: edgeOrderId, amount: 2500, currency: 'INR', status: 'authorized' }), { status: 200 }),
    });
    const authRes = await edgeAgent.post(`/api/orders/${edgeOrd.id}/payments/razorpay/verify`).send({
      razorpay_order_id: edgeOrderId,
      razorpay_payment_id: edgePayId,
      razorpay_signature: signPayment(edgeOrderId, edgePayId),
    });
    expect(authRes.status).toBe(409);
    expect(authRes.body.code).toBe('PAYMENT_NOT_FINAL');
    expect((await getPayment(edgeOrd.id)).status).toBe('PENDING');
  });

  it('handles concurrent duplicate Razorpay payment.captured webhooks with single commit and audit log', async () => {
    const { order, agent } = await createUpiOrder({ asStudent: true, qty: 2 });
    const rzpOrderId = nextOrderId();
    const rzpPaymentId = nextPaymentId();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderId, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
    });
    await agent.post(`/api/orders/${order.id}/payments/razorpay`).send({});

    const raw = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: rzpPaymentId, order_id: rzpOrderId, amount: 5000, currency: 'INR', status: 'captured' },
        },
      },
    });
    const sig = signWebhook(raw);
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post('/api/payments/razorpay/webhook')
          .set('content-type', 'application/json')
          .set('x-razorpay-signature', sig)
          .send(raw),
      ),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => r.body.duplicate === false)).toHaveLength(1);
    expect(results.filter((r) => r.body.duplicate === true)).toHaveLength(4);
    expect((await getPayment(order.id)).status).toBe('PAID');
    expect((await getReservation(order.id)).status).toBe('COMMITTED');

    const usedTxs = await db.select().from(schema.stockTransactions)
      .where(and(eq(schema.stockTransactions.referenceId, order.id), eq(schema.stockTransactions.type, 'USED')));
    expect(usedTxs).toHaveLength(1);
    const auditRows = await db.select().from(schema.auditLogs)
      .where(and(eq(schema.auditLogs.entityId, order.id), eq(schema.auditLogs.action, 'RAZORPAY_PAYMENT_PAID')));
    expect(auditRows).toHaveLength(1);
  });

  it('handles concurrent duplicate legacy /payments/upi/webhook callbacks with single commit and audit log', async () => {
    const prevSecret = process.env.UPI_WEBHOOK_SECRET;
    process.env.UPI_WEBHOOK_SECRET = 'legacy-conc-secret';
    const signLegacy = (raw: string) => crypto.createHmac('sha256', 'legacy-conc-secret').update(raw).digest('hex');

    try {
      const { order } = await createUpiOrder({ asStudent: true, qty: 2 });
      const legRef = `LEG-CONC-${Date.now()}`;
      const raw = JSON.stringify({ orderNo: order.orderNo, gatewayRef: legRef, status: 'PAID', amount: order.total });
      const sig = signLegacy(raw);

      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          request(app)
            .post('/api/payments/upi/webhook')
            .set('content-type', 'application/json')
            .set('x-signature', sig)
            .send(raw),
        ),
      );
      expect(results.every((r) => r.status === 200)).toBe(true);
      expect(results.filter((r) => r.body.duplicate === false)).toHaveLength(1);
      expect(results.filter((r) => r.body.duplicate === true)).toHaveLength(4);
      expect((await getPayment(order.id)).status).toBe('PAID');

      const usedTxs = await db.select().from(schema.stockTransactions)
        .where(and(eq(schema.stockTransactions.referenceId, order.id), eq(schema.stockTransactions.type, 'USED')));
      expect(usedTxs).toHaveLength(1);
      const auditRows = await db.select().from(schema.auditLogs)
        .where(and(eq(schema.auditLogs.entityId, order.id), eq(schema.auditLogs.action, 'UPI_WEBHOOK_PAYMENT_RECORDED')));
      expect(auditRows).toHaveLength(1);
    } finally {
      if (prevSecret === undefined) delete process.env.UPI_WEBHOOK_SECRET;
      else process.env.UPI_WEBHOOK_SECRET = prevSecret;
    }
  });

  it('treats retried Razorpay verify/webhook and legacy PAID webhook after cancel (PAID->REFUNDED) as idempotent duplicate', async () => {
    // Razorpay path: capture -> cancel (REFUNDED) -> retry webhook & verify -> 200 duplicate: true, status: REFUNDED
    const { order: rzpOrd, agent } = await createUpiOrder({ asStudent: true, qty: 1 });
    const rzpOrderId = nextOrderId();
    const rzpPaymentId = nextPaymentId();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderId, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
      onFetchPayment: () =>
        new Response(JSON.stringify({ id: rzpPaymentId, order_id: rzpOrderId, amount: 2500, currency: 'INR', status: 'captured' }), { status: 200 }),
    });
    await agent.post(`/api/orders/${rzpOrd.id}/payments/razorpay`).send({});
    const sig = signPayment(rzpOrderId, rzpPaymentId);

    const paid = await agent.post(`/api/orders/${rzpOrd.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderId,
      razorpay_payment_id: rzpPaymentId,
      razorpay_signature: sig,
    });
    expect(paid.status).toBe(200);
    expect(paid.body.status).toBe('PAID');

    const cancelled = await agent.post(`/api/orders/${rzpOrd.id}/cancel`).send({});
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.payment.status).toBe('REFUNDED');

    const hookRaw = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: rzpPaymentId, order_id: rzpOrderId, amount: 2500, currency: 'INR', status: 'captured' } } },
    });
    const hookRetry = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(hookRaw))
      .send(hookRaw);
    expect(hookRetry.status).toBe(200);
    expect(hookRetry.body.duplicate).toBe(true);
    expect(hookRetry.body.status).toBe('REFUNDED');

    const verifyRetry = await agent.post(`/api/orders/${rzpOrd.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderId,
      razorpay_payment_id: rzpPaymentId,
      razorpay_signature: sig,
    });
    expect(verifyRetry.status).toBe(200);
    expect(verifyRetry.body.duplicate).toBe(true);
    expect(verifyRetry.body.status).toBe('REFUNDED');

    // Legacy UPI webhook path: PAID -> cancel (REFUNDED) -> retry PAID -> 200 duplicate: true, status: REFUNDED
    const prevSecret = process.env.UPI_WEBHOOK_SECRET;
    process.env.UPI_WEBHOOK_SECRET = 'legacy-refund-secret';
    const signLegacy = (raw: string) => crypto.createHmac('sha256', 'legacy-refund-secret').update(raw).digest('hex');
    try {
      const { order: legOrd, agent: legAgent } = await createUpiOrder({ asStudent: true, qty: 1 });
      const legRef = `LEG-REF-${Date.now()}`;
      const raw = JSON.stringify({ orderNo: legOrd.orderNo, gatewayRef: legRef, status: 'PAID', amount: legOrd.total });
      const first = await request(app)
        .post('/api/payments/upi/webhook')
        .set('content-type', 'application/json')
        .set('x-signature', signLegacy(raw))
        .send(raw);
      expect(first.status).toBe(200);
      expect(first.body.status).toBe('PAID');

      const cancelLeg = await legAgent.post(`/api/orders/${legOrd.id}/cancel`).send({});
      expect(cancelLeg.status).toBe(200);
      expect(cancelLeg.body.payment.status).toBe('REFUNDED');

      const retryLeg = await request(app)
        .post('/api/payments/upi/webhook')
        .set('content-type', 'application/json')
        .set('x-signature', signLegacy(raw))
        .send(raw);
      expect(retryLeg.status).toBe(200);
      expect(retryLeg.body.duplicate).toBe(true);
      expect(retryLeg.body.status).toBe('REFUNDED');
    } finally {
      if (prevSecret === undefined) delete process.env.UPI_WEBHOOK_SECRET;
      else process.env.UPI_WEBHOOK_SECRET = prevSecret;
    }
  });

  it('treats late payment.failed webhook after order cancellation as idempotent 200 duplicate without mutating state', async () => {
    // 1) Razorpay path: initiate -> cancel (order CANCELLED, payment FAILED, gatewayRef still order_...) -> payment.failed webhook
    const { order: rzpOrd, agent } = await createUpiOrder({ asStudent: true, qty: 1 });
    const rzpOrderId = nextOrderId();
    const rzpPaymentId = nextPaymentId();
    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderId, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
    });
    await agent.post(`/api/orders/${rzpOrd.id}/payments/razorpay`).send({});

    const cancelled = await agent.post(`/api/orders/${rzpOrd.id}/cancel`).send({});
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('CANCELLED');
    expect(cancelled.body.payment.status).toBe('FAILED');
    expect(cancelled.body.payment.gatewayRef).toBe(rzpOrderId);

    const failRaw = JSON.stringify({
      event: 'payment.failed',
      payload: { payment: { entity: { id: rzpPaymentId, order_id: rzpOrderId, amount: 2500, currency: 'INR', status: 'failed' } } },
    });
    const rzpRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(failRaw))
      .send(failRaw);
    expect(rzpRes.status).toBe(200);
    expect(rzpRes.body.duplicate).toBe(true);
    expect(rzpRes.body.status).toBe('FAILED');

    const [rzpOrderAfter] = await db.select().from(schema.orders).where(eq(schema.orders.id, rzpOrd.id));
    expect(rzpOrderAfter.status).toBe('CANCELLED');
    const rzpPayAfter = await getPayment(rzpOrd.id);
    expect(rzpPayAfter.status).toBe('FAILED');
    expect(rzpPayAfter.gatewayRef).toBe(rzpOrderId);
    const rzpAudit = await db.select().from(schema.auditLogs)
      .where(and(eq(schema.auditLogs.entityId, rzpOrd.id), eq(schema.auditLogs.action, 'RAZORPAY_PAYMENT_FAILED')));
    expect(rzpAudit).toHaveLength(0);

    // Mismatched Razorpay order_id on a cancelled order is still rejected (409 PAYMENT_FINAL)
    const wrongOrderRaw = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: nextPaymentId(),
            order_id: nextOrderId(),
            amount: 2500,
            currency: 'INR',
            status: 'failed',
            notes: { orderId: rzpOrd.id },
          },
        },
      },
    });
    const wrongOrderRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(wrongOrderRaw))
      .send(wrongOrderRaw);
    expect(wrongOrderRes.status).toBe(409);
    expect(wrongOrderRes.body.code).toBe('PAYMENT_FINAL');

    // 2) Legacy UPI webhook path: order cancelled (gatewayRef null, status FAILED) -> late FAILED callback -> 200 duplicate
    const prevSecret = process.env.UPI_WEBHOOK_SECRET;
    process.env.UPI_WEBHOOK_SECRET = 'legacy-late-fail-secret';
    const signLegacy = (raw: string) => crypto.createHmac('sha256', 'legacy-late-fail-secret').update(raw).digest('hex');
    try {
      const { order: legOrd, agent: legAgent } = await createUpiOrder({ asStudent: true, qty: 1 });
      const legCancel = await legAgent.post(`/api/orders/${legOrd.id}/cancel`).send({});
      expect(legCancel.status).toBe(200);
      expect(legCancel.body.payment.status).toBe('FAILED');
      expect(legCancel.body.payment.gatewayRef).toBeNull();

      const legFailRaw = JSON.stringify({ orderNo: legOrd.orderNo, gatewayRef: `LEG-FAIL-${Date.now()}`, status: 'FAILED', amount: legOrd.total });
      const legRes = await request(app)
        .post('/api/payments/upi/webhook')
        .set('content-type', 'application/json')
        .set('x-signature', signLegacy(legFailRaw))
        .send(legFailRaw);
      expect(legRes.status).toBe(200);
      expect(legRes.body.duplicate).toBe(true);
      expect(legRes.body.status).toBe('FAILED');

      const legPayAfter = await getPayment(legOrd.id);
      expect(legPayAfter.status).toBe('FAILED');
      expect(legPayAfter.gatewayRef).toBeNull();
      const legAudit = await db.select().from(schema.auditLogs)
        .where(and(eq(schema.auditLogs.entityId, legOrd.id), eq(schema.auditLogs.action, 'UPI_WEBHOOK_PAYMENT_RECORDED')));
      expect(legAudit).toHaveLength(0);
    } finally {
      if (prevSecret === undefined) delete process.env.UPI_WEBHOOK_SECRET;
      else process.env.UPI_WEBHOOK_SECRET = prevSecret;
    }
  });

  it('blocks cross-order Razorpay verify replay against an uninitiated order (gatewayRef NULL) while preserving legitimate Order A verify', async () => {
    const orderA = await createUpiOrder({ asStudent: true, qty: 2 });
    const orderB = await createUpiOrder({ asStudent: true, qty: 2 });
    expect(orderA.order.total).toBe(orderB.order.total);

    const rzpOrderIdA = nextOrderId();
    const rzpPaymentIdA = nextPaymentId();
    const amountPaise = Math.round(Number(orderA.order.total) * 100);

    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderIdA, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
      onFetchPayment: () =>
        new Response(
          JSON.stringify({
            id: rzpPaymentIdA,
            order_id: rzpOrderIdA,
            amount: amountPaise,
            currency: 'INR',
            status: 'captured',
          }),
          { status: 200 },
        ),
    });

    // Initiate Razorpay only on Order A; Order B stays uninitiated with gatewayRef = NULL.
    const initA = await orderA.agent.post(`/api/orders/${orderA.order.id}/payments/razorpay`).send({});
    expect(initA.status).toBe(201);
    expect((await getPayment(orderA.order.id)).gatewayRef).toBe(rzpOrderIdA);
    expect((await getPayment(orderB.order.id)).gatewayRef).toBeNull();

    const sigA = signPayment(rzpOrderIdA, rzpPaymentIdA);

    // Attempt to replay Order A's valid Razorpay order/payment/signature against Order B (gatewayRef NULL).
    const replayB = await orderB.agent.post(`/api/orders/${orderB.order.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderIdA,
      razorpay_payment_id: rzpPaymentIdA,
      razorpay_signature: sigA,
    });
    expect(replayB.status).toBe(400);
    expect(replayB.body.code).toBe('ORDER_MISMATCH');

    // Order B must remain PENDING with gatewayRef NULL and ACTIVE reservation.
    const payB = await getPayment(orderB.order.id);
    expect(payB.status).toBe('PENDING');
    expect(payB.gatewayRef).toBeNull();
    expect((await getReservation(orderB.order.id)).status).toBe('ACTIVE');

    // Legitimate verification for Order A must still succeed and commit Order A's stock.
    const verifyA = await orderA.agent.post(`/api/orders/${orderA.order.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderIdA,
      razorpay_payment_id: rzpPaymentIdA,
      razorpay_signature: sigA,
    });
    expect(verifyA.status).toBe(200);
    expect(verifyA.body.status).toBe('PAID');
    expect(verifyA.body.duplicate).toBe(false);

    const payA = await getPayment(orderA.order.id);
    expect(payA.status).toBe('PAID');
    expect(payA.gatewayRef).toBe(rzpPaymentIdA);
    expect((await getReservation(orderA.order.id)).status).toBe('COMMITTED');

    // Confirm Order B is still untouched after Order A settles.
    expect((await getPayment(orderB.order.id)).status).toBe('PENDING');
    expect((await getPayment(orderB.order.id)).gatewayRef).toBeNull();

    // Idempotent retry on Order A after settlement continues to succeed.
    const retryA = await orderA.agent.post(`/api/orders/${orderA.order.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderIdA,
      razorpay_payment_id: rzpPaymentIdA,
      razorpay_signature: sigA,
    });
    expect(retryA.status).toBe(200);
    expect(retryA.body.duplicate).toBe(true);
    expect(retryA.body.status).toBe('PAID');
  });

  it('rejects verify when payment.gatewayRef is a mismatched non-order_ reference or spoofed notes target another order', async () => {
    const orderA = await createUpiOrder({ asStudent: true, qty: 2 });
    const orderB = await createUpiOrder({ asStudent: true, qty: 2 });
    const rzpOrderIdA = nextOrderId();
    const rzpPaymentIdA = nextPaymentId();
    const amountPaise = Math.round(Number(orderA.order.total) * 100);

    mockRazorpayFetch({
      onCreateOrder: (body) =>
        new Response(JSON.stringify({ id: rzpOrderIdA, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }),
      onFetchPayment: () =>
        new Response(
          JSON.stringify({
            id: rzpPaymentIdA,
            order_id: rzpOrderIdA,
            amount: amountPaise,
            currency: 'INR',
            status: 'captured',
          }),
          { status: 200 },
        ),
    });

    await orderA.agent.post(`/api/orders/${orderA.order.id}/payments/razorpay`).send({});
    await db.update(schema.payments).set({ gatewayRef: 'MANUAL-REF-123' }).where(eq(schema.payments.orderId, orderB.order.id));

    const replayB = await orderB.agent.post(`/api/orders/${orderB.order.id}/payments/razorpay/verify`).send({
      razorpay_order_id: rzpOrderIdA,
      razorpay_payment_id: rzpPaymentIdA,
      razorpay_signature: signPayment(rzpOrderIdA, rzpPaymentIdA),
    });
    expect(replayB.status).toBe(400);
    expect(replayB.body.code).toBe('ORDER_MISMATCH');
    expect((await getPayment(orderB.order.id)).status).toBe('PENDING');
    expect((await getPayment(orderB.order.id)).gatewayRef).toBe('MANUAL-REF-123');

    // Webhook referencing Order A's order_id with spoofed notes pointing to Order B settles Order A, never Order B.
    const webhookRaw = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: rzpPaymentIdA,
            order_id: rzpOrderIdA,
            amount: amountPaise,
            currency: 'INR',
            status: 'captured',
            notes: { orderId: orderB.order.id, orderNo: orderB.order.orderNo },
          },
        },
      },
    });
    const whRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhook(webhookRaw))
      .send(webhookRaw);
    expect(whRes.status).toBe(200);
    expect(whRes.body.orderNo).toBe(orderA.order.orderNo);
    expect((await getPayment(orderA.order.id)).status).toBe('PAID');
    expect((await getPayment(orderB.order.id)).status).toBe('PENDING');
  });
});
