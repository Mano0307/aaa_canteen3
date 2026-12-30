 import { Router } from 'express';
import { z } from 'zod';
import crypto from 'node:crypto';
import express from 'express';
import QRCode from 'qrcode';
import { and, desc, eq, gte, lt, inArray, sql, ilike, or } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { bad, forbidden, notFound, conflict, unauthorized } from '../lib/errors.js';
import { canteenAccess, hasRole, optionalAuth, requireAuth, type AuthUser } from '../middleware/auth.js';
import { advanceOrder, cancelOrder, placeOrder } from '../services/orders.js';
import { confirmCollection, logAttempt, verifyToken, normaliseToken } from '../services/collection.js';
import { emitToCanteen, emitToUser } from '../realtime.js';
import { audit } from '../lib/audit.js';
import { todayStr } from '../lib/util.js';
import { commitOrderStock, releaseOrderStock } from '../services/stock.js';
import {
  notifyOrderStatus,
  notifyKitchenNewOrder,
  notifyCounterVerifyPayment,
} from '../services/notify.js';

const { orders, orderItems, payments, collectionTokens, canteens, users, collectionLogs } = schema;
export const ordersRouter = Router();

const phone = z.string().trim().regex(/^[+\d][\d\s-]{7,14}$/, 'Invalid phone');
const itemsSchema = z.array(z.object({ foodItemId: z.string().uuid(), quantity: z.number().int().min(1).max(20) })).min(1).max(30);

async function orderView(orderId: string, withToken: boolean) {
  const [o] = await db.select({ o: orders, canteenName: canteens.name, collegeId: canteens.collegeId })
    .from(orders)
    .innerJoin(canteens, eq(canteens.id, orders.canteenId))
    .where(eq(orders.id, orderId));
  if (!o) throw notFound('Order not found');
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  const [payment] = await db.select().from(payments).where(eq(payments.orderId, orderId));
  const [tok] = await db.select().from(collectionTokens).where(eq(collectionTokens.orderId, orderId));
  const view: any = {
    ...o.o,
    canteenName: o.canteenName,
    items,
    payment: payment && { ...payment, label: payment.isDemo ? 'DEMO payment (not a real transaction)' : undefined },
    tokenStatus: tok?.status,
  };
  if (withToken && tok) {
    view.tokenCode = tok.tokenCode;
    view.qr = await QRCode.toDataURL(`AAAC:${tok.tokenCode}`, { margin: 1, width: 240 });
  }
  return view;
}

/** Owner, authorised staff of that canteen, or a guest presenting the matching phone. */
async function viewerCanSee(req: any, orderId: string) {
  const [o] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!o) throw notFound('Order not found');
  const u: AuthUser | undefined = req.user;
  if (u && o.userId === u.id) return o;
  if (u) {
    try {
      await canteenAccess(u, o.canteenId);
      return o;
    } catch {
      /* fall through */
    }
  }
  const ph = typeof req.query.phone === 'string' ? req.query.phone : req.body?.phone;
  if (!o.userId && ph && o.guestPhone && ph.replace(/\D/g, '') === o.guestPhone.replace(/\D/g, '')) return o;
  throw forbidden('Not your order');
}

// ───── customer ordering (students, teachers, guests) ─────
ordersRouter.post('/orders', optionalAuth, async (req, res) => {
  const b = z.object({
    canteenId: z.string().uuid(),
    items: itemsSchema,
    paymentMethod: z.enum(['CASH', 'UPI']),
    pickupTime: z.string().datetime().optional(),
    notes: z.string().max(200).optional(),
    guest: z.object({ name: z.string().trim().min(2).max(80), phone }).optional(),
  }).parse(req.body);

  const [c] = await db.select().from(canteens).where(eq(canteens.id, b.canteenId));
  if (!c) throw notFound('Canteen not found');

  const u = req.user;
  let userId: string | null = null;
  let type: 'PREBOOK' | 'WALKIN' | 'GUEST' = 'GUEST';
  if (u) {
    if (!hasRole(u, 'STUDENT', 'TEACHER', 'GUEST')) throw forbidden('Use the counter to create orders for customers');
    if (u.collegeId !== c.collegeId) throw forbidden('Your account belongs to a different college', 'WRONG_COLLEGE');
    userId = u.id;
    type = b.pickupTime ? 'PREBOOK' : 'WALKIN';
  } else if (!b.guest) {
    throw bad('Guest name and phone are required', 'GUEST_DETAILS');
  }

  const pickup = b.pickupTime ? new Date(b.pickupTime) : null;
  if (pickup && pickup.getTime() < Date.now() - 60e3) throw bad('Pickup time is in the past');

  const o = await placeOrder({
    canteenId: b.canteenId,
    items: b.items,
    paymentMethod: b.paymentMethod,
    type,
    pickupTime: pickup,
    notes: b.notes,
    userId,
    guest: b.guest,
  });

  if (b.paymentMethod === 'UPI') {
    const [pay] = await db.select().from(payments).where(eq(payments.orderId, o.id));
    await notifyKitchenNewOrder(o.canteenId, o.id, o.orderNo, pay?.status !== 'PAID').catch((e) => console.error('kitchen notice failed', e));
  }

  emitToCanteen(o.canteenId, 'order:new', { orderId: o.id, orderNo: o.orderNo });
  emitToCanteen(o.canteenId, 'stock:update', { canteenId: o.canteenId });
  res.status(201).json(await orderView(o.id, true));
});

ordersRouter.get('/orders/mine', requireAuth, async (req, res) => {
  const rows = await db.select({ id: orders.id }).from(orders)
    .where(eq(orders.userId, req.user!.id))
    .orderBy(desc(orders.placedAt))
    .limit(100);
  res.json(await Promise.all(rows.map((r) => orderView(r.id, true))));
});

ordersRouter.get('/orders/track', async (req, res) => {
  const { orderNo, phone: ph } = z.object({
    orderNo: z.string().min(3),
    phone: z.string().min(6),
  }).parse(req.query);

  const [o] = await db.select().from(orders).where(eq(orders.orderNo, orderNo.trim().toUpperCase()));
  if (!o) throw notFound('No matching order');

  const want = ph.replace(/\D/g, '').slice(-10);
  let stored = o.guestPhone ?? null;
  if (!stored && o.userId) {
    const [owner] = await db.select({ phone: users.phone }).from(users).where(eq(users.id, o.userId));
    stored = owner?.phone ?? null;
  }
  const have = (stored ?? '').replace(/\D/g, '').slice(-10);
  if (!have || have !== want) throw notFound('No matching order');

  res.json(await orderView(o.id, true));
});

ordersRouter.get('/orders/:id', optionalAuth, async (req, res) => {
  const o = await viewerCanSee(req, req.params.id);
  res.json(await orderView(o.id, true));
});

ordersRouter.post('/orders/:id/cancel', optionalAuth, async (req, res) => {
  const o = await viewerCanSee(req, req.params.id);
  const u = req.user;
  let allowed = !!u && o.userId === u.id && o.status === 'PLACED';
  if (!allowed && u) {
    try {
      await canteenAccess(u, o.canteenId, 'canBill');
      allowed = true;
    } catch {
      /* not staff */
    }
  }
  if (!allowed && !o.userId && o.status === 'PLACED') allowed = true; // guest who proved phone ownership
  if (!allowed) throw forbidden('Cannot cancel this order');

  await cancelOrder(o.id, o.canteenId, u?.id ?? null);
  emitToCanteen(o.canteenId, 'order:update', { orderId: o.id, status: 'CANCELLED' });
  res.json(await orderView(o.id, true));
});

// DEMO UPI: clearly flagged, never a real transaction. Disabled when DEMO_PAYMENTS=false.
ordersRouter.post('/orders/:id/demo-pay', optionalAuth, async (req, res) => {
  if (process.env.DEMO_PAYMENTS === 'false') throw forbidden('Demo payments are disabled', 'DEMO_DISABLED');
  const o = await viewerCanSee(req, req.params.id);

  await db.transaction(async (tx) => {
    const upd = await tx.update(payments)
      .set({
        status: 'PAID',
        paidAt: new Date(),
        gatewayRef: 'DEMO-' + crypto.randomBytes(4).toString('hex'),
        isDemo: true,
      })
      .where(and(
        eq(payments.orderId, o.id),
        eq(payments.method, 'UPI'),
        eq(payments.status, 'PENDING'),
      ))
      .returning();

    if (!upd.length) throw conflict('No pending UPI payment on this order');
    await commitOrderStock(tx, o.id);
  });

  // Demo UPI payment completes an online order, so the kitchen is told about it now.
  await notifyKitchenNewOrder(o.canteenId, o.id, o.orderNo).catch((e) => console.error('kitchen notice failed', e));
  emitToCanteen(o.canteenId, 'order:update', { orderId: o.id, payment: 'PAID' });
  res.json({ demo: true, order: await orderView(o.id, true) });
});

// Real gateway hook: accepted only with a valid HMAC signature (UPI_WEBHOOK_SECRET). Disabled if no secret is configured.
ordersRouter.post('/payments/upi/webhook', express.raw({ type: '*/*', limit: '20kb' }), async (req, res) => {
  const secret = process.env.UPI_WEBHOOK_SECRET;
  if (!secret) return void res.status(501).json({ error: 'UPI gateway not configured' });

  const sig = String(req.headers['x-signature'] || '');
  const mac = crypto.createHmac('sha256', secret).update(req.body).digest('hex');
  if (sig.length !== mac.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(mac))) {
    throw unauthorized('Bad signature', 'BAD_SIGNATURE');
  }

  const b = z.object({
    orderNo: z.string(),
    gatewayRef: z.string(),
    status: z.enum(['PAID', 'FAILED']),
    amount: z.string(),
  }).parse(JSON.parse(req.body.toString()));

  const [o] = await db.select().from(orders).where(eq(orders.orderNo, b.orderNo));
  if (!o || Number(o.total) !== Number(b.amount)) throw bad('Order/amount mismatch');

  await db.transaction(async (tx) => {
    const upd = await tx.update(payments)
      .set({
        status: b.status,
        gatewayRef: b.gatewayRef,
        isDemo: false,
        paidAt: b.status === 'PAID' ? new Date() : null,
      })
      .where(and(
        eq(payments.orderId, o.id),
        eq(payments.method, 'UPI'),
        eq(payments.status, 'PENDING'),
      ))
      .returning();

    if (upd.length) {
      if (b.status === 'PAID') await commitOrderStock(tx, o.id);
      else await releaseOrderStock(tx, o.id);
      return;
    }

    // Accept duplicate webhook delivery only when the same status was already recorded.
    const [existing] = await tx.select()
      .from(payments)
      .where(and(eq(payments.orderId, o.id), eq(payments.method, 'UPI')));

    if (!existing || existing.status !== b.status || existing.gatewayRef !== b.gatewayRef) {
      throw conflict('Payment already recorded with different payment details', 'PAYMENT_FINAL');
    }
  });

  if (b.status === 'PAID') {
    await notifyKitchenNewOrder(o.canteenId, o.id, o.orderNo).catch((e) => console.error('kitchen notice failed', e));
  }
  emitToCanteen(o.canteenId, 'order:update', { orderId: o.id, payment: b.status });
  res.json({ ok: true });
});

// ───── staff: counter / cashier ─────
ordersRouter.post('/canteens/:id/counter-orders', requireAuth, async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, 'canBill');
  const b = z.object({
    items: itemsSchema,
    paymentMethod: z.enum(['CASH', 'UPI']),
    customerName: z.string().trim().max(80).optional(),
    customerPhone: phone.optional(),
    recordPaid: z.boolean().default(false),
    upiReference: z.string().max(60).optional(),
  }).parse(req.body);

  const o = await placeOrder({
    canteenId: c.id,
    items: b.items,
    paymentMethod: b.paymentMethod,
    type: 'WALKIN',
    createdByStaffId: req.user!.id,
    guest: { name: b.customerName || 'Walk-in', phone: b.customerPhone || '0000000000' },
  });

  if (b.recordPaid) {
    await db.transaction(async (tx) => {
      const upd = await tx.update(payments)
        .set({
          status: 'PAID',
          paidAt: new Date(),
          recordedById: req.user!.id,
          isDemo: false,
          gatewayRef: b.upiReference,
        })
        .where(and(
          eq(payments.orderId, o.id),
          eq(payments.status, 'PENDING'),
        ))
        .returning();

      if (!upd.length) throw conflict('Payment already recorded', 'PAYMENT_FINAL');
      await commitOrderStock(tx, o.id);
    });
  }

  emitToCanteen(c.id, 'order:new', { orderId: o.id, orderNo: o.orderNo });
  res.status(201).json(await orderView(o.id, true));
});

ordersRouter.post('/orders/:id/payment', requireAuth, async (req, res) => {
  const [o] = await db.select().from(orders).where(eq(orders.id, req.params.id));
  if (!o) throw notFound('Order not found');
  await canteenAccess(req.user!, o.canteenId, 'canBill');

  const b = z.object({
    status: z.enum(['PAID', 'FAILED']),
    reference: z.string().max(60).optional(),
  }).parse(req.body);

  await db.transaction(async (tx) => {
    const upd = await tx.update(payments)
      .set({
        status: b.status,
        paidAt: b.status === 'PAID' ? new Date() : null,
        recordedById: req.user!.id,
        isDemo: false,
        gatewayRef: b.reference,
      })
      .where(and(
        eq(payments.orderId, o.id),
        eq(payments.status, 'PENDING'),
      ))
      .returning();

    if (!upd.length) throw conflict('Payment already recorded', 'PAYMENT_FINAL');

    if (b.status === 'PAID') await commitOrderStock(tx, o.id);
    else await releaseOrderStock(tx, o.id);
  });

  await audit(req.user!.id, req.user!.collegeId, 'PAYMENT_RECORDED', 'order', o.id, { status: b.status });
  emitToCanteen(o.canteenId, 'order:update', { orderId: o.id, payment: b.status });
  res.json(await orderView(o.id, true));
});

ordersRouter.get('/canteens/:id/orders', requireAuth, async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, ['canBill', 'canKitchen', 'canCollect']);
  const q = z.object({
    status: z.string().optional(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    search: z.string().max(40).optional(),
  }).parse(req.query);

  const statuses = q.status?.split(',').filter((s) =>
    (schema.orderStatus.enumValues as readonly string[]).includes(s)) as any[] | undefined;
  const day = q.date ?? todayStr();

  const rows = await db.select({ id: orders.id }).from(orders).where(and(
    eq(orders.canteenId, c.id),
    statuses?.length ? inArray(orders.status, statuses) : undefined,
    q.date || !statuses?.length
      ? sql`(${orders.placedAt} at time zone ${process.env.APP_TZ || 'Asia/Kolkata'})::date = ${day}`
      : undefined,
    q.search ? or(ilike(orders.orderNo, `%${q.search}%`), ilike(orders.guestName, `%${q.search}%`)) : undefined,
  )).orderBy(desc(orders.placedAt)).limit(200);

  res.json(await Promise.all(rows.map((r) => orderView(r.id, true))));
});

// Kitchen status change. Customer gets the status notice. When the kitchen marks an
// unpaid order READY, the food counter is asked to verify the payment.
ordersRouter.post('/orders/:id/status', requireAuth, async (req, res) => {
  const { status } = z.object({ status: z.enum(['ACCEPTED', 'PREPARING', 'READY']) }).parse(req.body);
  const [o] = await db.select().from(orders).where(eq(orders.id, req.params.id));
  if (!o) throw notFound('Order not found');
  await canteenAccess(req.user!, o.canteenId, ['canKitchen', 'canBill']);

  await advanceOrder(o.id, o.canteenId, status, req.user!.id);
  await notifyOrderStatus(o.id, o.userId, o.orderNo, status).catch((e) => console.error('order notice failed', e));

  if (status === 'READY') {
    const [pay] = await db.select().from(payments).where(eq(payments.orderId, o.id));
    if (pay && pay.status !== 'PAID') {
      await notifyCounterVerifyPayment(o.canteenId, o.id, o.orderNo).catch((e) => console.error('verify notice failed', e));
    }
  }

  emitToCanteen(o.canteenId, 'order:update', { orderId: o.id, status });
  if (o.userId) emitToUser(o.userId, 'order:update', { orderId: o.id, status });
  res.json(await orderView(o.id, true));
});

// ───── collection ─────
const tokenBody = z.object({ token: z.string().trim().min(4).max(30) });

async function collectionGuard(req: any, canteenId: string, raw: string) {
  try {
    return await canteenAccess(req.user!, canteenId, 'canCollect');
  } catch (e: any) {
    // Unauthorised staff: reject and log. The token is NOT looked up or consumed.
    await logAttempt(req.user?.id ?? null, canteenId, normaliseToken(raw), 'UNAUTHORISED');
    throw Object.assign(e, { collectionResult: 'UNAUTHORISED' });
  }
}

const pub = (r: any) => ({
  result: r.result,
  order: r.order && r.result !== 'WRONG_CANTEEN'
    ? { id: r.order.id, orderNo: r.order.orderNo, status: r.order.status }
    : undefined,
});

ordersRouter.post('/canteens/:id/collection/verify', requireAuth, async (req, res) => {
  const { token } = tokenBody.parse(req.body);
  await collectionGuard(req, req.params.id, token);
  const r = await verifyToken(req.user!.id, req.params.id, token);
  res.status(r.result === 'SUCCESS' ? 200 : 422).json({
    ...pub(r),
    valid: r.result === 'SUCCESS',
    details: r.order && r.result !== 'WRONG_CANTEEN' ? await orderView(r.order.id, false) : undefined,
  });
});

ordersRouter.post('/canteens/:id/collection/confirm', requireAuth, async (req, res) => {
  const { token } = tokenBody.parse(req.body);
  await collectionGuard(req, req.params.id, token);
  const r = await confirmCollection(req.user!.id, req.params.id, token);
  if (r.result === 'SUCCESS') {
    await notifyOrderStatus(r.order!.id, r.order!.userId, r.order!.orderNo, 'COLLECTED').catch((e) => console.error('collect notice failed', e));
    emitToCanteen(req.params.id, 'order:update', { orderId: r.order!.id, status: 'COLLECTED' });
    if (r.order!.userId) emitToUser(r.order!.userId, 'order:update', { orderId: r.order!.id, status: 'COLLECTED' });
  }
  res.status(r.result === 'SUCCESS' ? 200 : 422).json({ ...pub(r), collected: r.result === 'SUCCESS' });
});

ordersRouter.get('/canteens/:id/collection/ready', requireAuth, async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, 'canCollect');
  const rows = await db.select({ id: orders.id }).from(orders)
    .where(and(eq(orders.canteenId, c.id), eq(orders.status, 'READY')))
    .orderBy(orders.readyAt);
  res.json(await Promise.all(rows.map((r) => orderView(r.id, true))));
});

ordersRouter.get('/canteens/:id/collection/history', requireAuth, async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, 'canCollect');
  res.json(await db.select({ log: collectionLogs, staffName: users.fullName }).from(collectionLogs)
    .leftJoin(users, eq(users.id, collectionLogs.staffId))
    .where(eq(collectionLogs.canteenId, c.id))
    .orderBy(desc(collectionLogs.createdAt))
    .limit(100));
});

ordersRouter.get('/orders/:id/feedback', requireAuth, async (req, res) => {
  const [o] = await db.select().from(orders).where(and(eq(orders.id, req.params.id), eq(orders.userId, req.user!.id)));
  if (!o) throw notFound('Order not found');
  const [fb] = await db.select().from(schema.feedback).where(eq(schema.feedback.orderId, o.id));
  res.json(fb ?? null);
});

ordersRouter.post('/orders/:id/feedback', requireAuth, async (req, res) => {
  const b = z.object({ rating: z.number().int().min(1).max(5), comment: z.string().max(500).optional() }).parse(req.body);
  const [o] = await db.select().from(orders).where(and(eq(orders.id, req.params.id), eq(orders.userId, req.user!.id)));
  if (!o) throw notFound('Order not found');
  if (o.status !== 'COLLECTED') throw conflict('You can review after collecting the order');
  await db.insert(schema.feedback).values({ orderId: o.id, userId: req.user!.id, ...b });
  res.status(201).json({ ok: true });
});