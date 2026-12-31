import { Router } from 'express';
import { z } from 'zod';
import crypto from 'node:crypto';
import express from 'express';
import QRCode from 'qrcode';
import { and, desc, eq, gte, lt, inArray, sql, ilike, or, ne, isNull } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { bad, forbidden, notFound, conflict, unauthorized } from '../lib/errors.js';
import { canteenAccess, hasRole, optionalAuth, requireAuth, type AuthUser } from '../middleware/auth.js';
import { advanceOrder, cancelOrder, placeOrder } from '../services/orders.js';
import {
  confirmCollection,
  decryptToken,
  enforceCollectionRateLimit,
  logAttempt,
  normaliseToken,
  releaseCollectionAttempt,
  verifyToken,
} from '../services/collection.js';
import { emitToCanteen, emitToUser } from '../realtime.js';
import { audit } from '../lib/audit.js';
import { todayStr } from '../lib/util.js';
import { commitOrderStock, releaseOrderStock } from '../services/stock.js';
import { isPastEffectiveClosingTime, orderCollectionDate, resolveEffectiveDailyHours } from '../services/hours.js';
import {
  createRazorpayOrder,
  fetchRazorpayPayment,
  getRazorpayConfig,
  getRazorpayWebhookSecret,
  toPaise,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
} from '../services/razorpay.js';

const { orders, orderItems, payments, collectionTokens, canteens, users, collectionLogs, orderStockReservations, notifications } = schema;
export const ordersRouter = Router();

const phone = z.string().trim().regex(/^[+\d][\d\s-]{7,14}$/, 'Invalid phone');
const optionalRef = z.string().max(60).trim().transform((v) => (v === '' ? undefined : v)).optional();
const itemsSchema = z.array(z.object({ foodItemId: z.string().uuid(), quantity: z.number().int().min(1).max(20) })).min(1).max(30);
const idempotencyKey = (req: any) => z.string().trim().min(8).max(100).optional().parse(req.get('idempotency-key') ?? undefined);
export const collectionQrPayload = (token: string) => `AAAC:${token}`;
export const collectionHistoryLogFields = {
  id: collectionLogs.id,
  orderId: collectionLogs.orderId,
  canteenId: collectionLogs.canteenId,
  staffId: collectionLogs.staffId,
  result: collectionLogs.result,
  createdAt: collectionLogs.createdAt,
};

async function orderView(orderId: string, withToken: boolean) {
  const [o] = await db
    .select({
      o: orders,
      canteenName: canteens.name,
      collegeId: canteens.collegeId,
      customerFullName: users.fullName,
    })
    .from(orders)
    .innerJoin(canteens, eq(canteens.id, orders.canteenId))
    .leftJoin(users, eq(users.id, orders.userId))
    .where(eq(orders.id, orderId));
  if (!o) throw notFound('Order not found');
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  const [payment] = await db.select().from(payments).where(eq(payments.orderId, orderId));
  const [tok] = await db.select().from(collectionTokens).where(eq(collectionTokens.orderId, orderId));
  const [fb] = await db.select({
    id: schema.feedback.id,
    orderId: schema.feedback.orderId,
    userId: schema.feedback.userId,
    rating: schema.feedback.rating,
    comment: schema.feedback.comment,
    createdAt: schema.feedback.createdAt,
  }).from(schema.feedback)
    .where(eq(schema.feedback.orderId, orderId))
    .orderBy(desc(schema.feedback.createdAt))
    .limit(1);
  const now = new Date();
  const scheduleDate = orderCollectionDate(o.o);
  const hours = await resolveEffectiveDailyHours(db, o.o.canteenId, scheduleDate, { now });
  const closingExpired = isPastEffectiveClosingTime(hours.effectiveClosingAt, now);
  const customerName = o.o.userId ? (o.customerFullName ?? null) : (o.o.guestName ?? null);
  const { guestPhone: _guestPhone, ...safeOrder } = o.o;
  const view: any = {
    ...(withToken ? o.o : safeOrder),
    customerName,
    canteenName: o.canteenName,
    items,
    payment: payment && { ...payment, label: payment.isDemo ? 'DEMO payment (not a real transaction)' : undefined },
    tokenStatus: tok?.status,
    tokenExpiresAt: tok?.expiresAt,
    scheduleDate: hours.scheduleDate,
    effectiveClosingTime: hours.closingTime,
    effectiveClosingAt: hours.effectiveClosingAt.toISOString(),
    isCollectionClosed: closingExpired,
    feedback: fb ?? null,
  };
  if (withToken && tok && tok.status === 'ACTIVE' && tok.expiresAt.getTime() > now.getTime() && !closingExpired) {
    const plainToken = decryptToken(tok.tokenCipher, { orderId });
    if (plainToken) {
      view.tokenCode = plainToken;
      view.qr = await QRCode.toDataURL(collectionQrPayload(plainToken), { margin: 1, width: 240 });
    }
  }
  return view;
}

/** Owner, authorised staff of that canteen, or a guest presenting the matching phone. */
async function viewerCanSee(req: any, orderId: string) {
  const [o] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!o) throw notFound('Order not found');
  const u: AuthUser | undefined = req.user;
  if (u && o.userId === u.id) return o;
  if (u) { try { await canteenAccess(u, o.canteenId); return o; } catch { /* fall through */ } }
  const ph = typeof req.query.phone === 'string' ? req.query.phone : req.body?.phone;
  if (!o.userId && ph && o.guestPhone && ph.replace(/\D/g, '') === o.guestPhone.replace(/\D/g, '')) return o;
  throw forbidden('Not your order');
}

/** Order owner, guest presenting matching phone, or authorised billing staff of that canteen. */
async function paymentActorCanAccess(req: any, orderId: string) {
  const [o] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!o) throw notFound('Order not found');
  const u: AuthUser | undefined = req.user;
  if (u && o.userId === u.id) return o;
  if (u) {
    await canteenAccess(u, o.canteenId, 'canBill');
    return o;
  }
  const ph = typeof req.query.phone === 'string' ? req.query.phone : req.body?.phone;
  if (!o.userId && ph && o.guestPhone && ph.replace(/\D/g, '') === o.guestPhone.replace(/\D/g, '')) return o;
  throw forbidden('Not your order');
}

function isUniqueViolation(err: unknown, constraintName?: string): boolean {
  const e = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } } | null;
  const code = e?.code ?? e?.cause?.code;
  const constraint = e?.constraint ?? e?.cause?.constraint;
  if (code !== '23505') return false;
  return !constraintName || constraint === constraintName;
}

// ───── customer ordering (students, teachers, guests) ─────
ordersRouter.post('/orders', optionalAuth, async (req, res) => {
  const b = z.object({
    canteenId: z.string().uuid(), items: itemsSchema, paymentMethod: z.enum(['CASH', 'UPI']),
    pickupTime: z.string().datetime().optional(), notes: z.string().max(200).optional(),
    guest: z.object({ name: z.string().trim().min(2).max(80), phone }).optional(),
  }).parse(req.body);
  const [c] = await db.select().from(canteens).where(eq(canteens.id, b.canteenId));
  if (!c) throw notFound('Canteen not found');
  const u = req.user;
  let userId: string | null = null; let type: 'PREBOOK' | 'WALKIN' | 'GUEST' = 'GUEST';
  if (u) {
    if (!hasRole(u, 'STUDENT', 'TEACHER')) throw forbidden('Use the counter to create orders for customers');
    if (u.collegeId !== c.collegeId) throw forbidden('Your account belongs to a different college', 'WRONG_COLLEGE');
    userId = u.id; type = b.pickupTime ? 'PREBOOK' : 'WALKIN';
  } else if (!b.guest) throw bad('Guest name and phone are required', 'GUEST_DETAILS');
  const pickup = b.pickupTime ? new Date(b.pickupTime) : null;
  if (pickup && pickup.getTime() < Date.now() - 60e3) throw bad('Pickup time is in the past');
  const o = await placeOrder({ canteenId: b.canteenId, items: b.items, paymentMethod: b.paymentMethod, type, pickupTime: pickup,
    notes: b.notes, userId, guest: userId ? undefined : b.guest, idempotencyKey: idempotencyKey(req) });
  if (o.created) {
    emitToCanteen(o.canteenId, 'order:new', { orderId: o.id, orderNo: o.orderNo });
    emitToCanteen(o.canteenId, 'stock:update', { canteenId: o.canteenId });
  }
  res.status(201).json(await orderView(o.id, true));
});

ordersRouter.get('/orders/mine', requireAuth, async (req, res) => {
  const rows = await db.select({ id: orders.id }).from(orders).where(eq(orders.userId, req.user!.id)).orderBy(desc(orders.placedAt)).limit(100);
  res.json(await Promise.all(rows.map((r) => orderView(r.id, true))));
});

ordersRouter.get('/orders/track', optionalAuth, async (req, res) => {
  const { orderNo, phone: ph } = z.object({ orderNo: z.string().min(3), phone: phone.optional() }).parse(req.query);
  const [o] = await db.select().from(orders).where(eq(orders.orderNo, orderNo.trim()));
  if (!o) throw notFound('No matching order');
  if (req.user && o.userId === req.user.id) {
    return void res.json(await orderView(o.id, true));
  }
  if (!o.userId && ph && o.guestPhone && o.guestPhone.replace(/\D/g, '') === ph.replace(/\D/g, '')) {
    return void res.json(await orderView(o.id, true));
  }
  throw notFound('No matching order');
});

ordersRouter.get('/orders/:id', optionalAuth, async (req, res) => { const o = await viewerCanSee(req, req.params.id); res.json(await orderView(o.id, true)); });

ordersRouter.post('/orders/:id/cancel', optionalAuth, async (req, res) => {
  const o = await viewerCanSee(req, req.params.id);
  const u = req.user; let allowed = !!u && o.userId === u.id && o.status === 'PLACED';
  if (!allowed && u) { try { await canteenAccess(u, o.canteenId, 'canBill'); allowed = true; } catch {} }
  if (!allowed && !o.userId && o.status === 'PLACED') allowed = true; // guest who proved phone ownership
  if (!allowed) throw forbidden('Cannot cancel this order');
  await cancelOrder(o.id, o.canteenId, u?.id ?? null);
  emitToCanteen(o.canteenId, 'order:update', { orderId: o.id, status: 'CANCELLED' });
  if (o.userId) emitToUser(o.userId, 'order:update', { orderId: o.id, status: 'CANCELLED' });
  res.json(await orderView(o.id, true));
});

// DEMO UPI: clearly flagged, never a real transaction. Disabled when DEMO_PAYMENTS=false.
ordersRouter.post('/orders/:id/demo-pay', optionalAuth, async (req, res) => {
  if (process.env.DEMO_PAYMENTS === 'false') throw forbidden('Demo payments are disabled', 'DEMO_DISABLED');
  const o = await viewerCanSee(req, req.params.id);
  await db.transaction(async (tx) => {
  const [existingPayment] = await tx
    .select()
    .from(payments)
    .where(and(eq(payments.orderId, o.id), eq(payments.method, 'UPI')))
    .for('update');
  if (existingPayment?.gatewayRef && (existingPayment.gatewayRef.startsWith('order_') || existingPayment.gatewayRef.startsWith('pay_'))) {
    throw conflict('Cannot use demo payment after a Razorpay payment has been initiated', 'RAZORPAY_PAYMENT_ACTIVE');
  }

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
      or(isNull(payments.gatewayRef), sql`(${payments.gatewayRef} NOT LIKE 'order_%' AND ${payments.gatewayRef} NOT LIKE 'pay_%')`),
    ))
    .returning();

  if (!upd.length) throw conflict('No pending UPI payment on this order');

  await commitOrderStock(tx, o.id);
});
  emitToCanteen(o.canteenId, 'order:update', { orderId: o.id, payment: 'PAID' });
  res.json({ demo: true, order: await orderView(o.id, true) });
});

// Real gateway hook: accepted only with a valid HMAC signature (UPI_WEBHOOK_SECRET). Disabled if no secret is configured.
ordersRouter.post('/payments/upi/webhook', express.raw({ type: '*/*', limit: '20kb' }), async (req, res) => {
  const secret = process.env.UPI_WEBHOOK_SECRET;
  if (!secret) return void res.status(501).json({ error: 'UPI gateway not configured' });
  const sig = String(req.headers['x-signature'] || '');
  const mac = crypto.createHmac('sha256', secret).update(req.body).digest('hex');
  if (sig.length !== mac.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(mac))) throw unauthorized('Bad signature', 'BAD_SIGNATURE');
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(req.body.toString('utf8'));
  } catch {
    throw bad('Invalid JSON payload', 'INVALID_JSON');
  }
  const b = z.object({ orderNo: z.string(), gatewayRef: z.string(), status: z.enum(['PAID', 'FAILED']), amount: z.string() }).parse(parsedJson);
  const [o] = await db.select().from(orders).where(eq(orders.orderNo, b.orderNo));
  if (!o) throw bad('Order/amount mismatch');
  let expectedPaise: number;
  let receivedPaise: number;
  try {
    expectedPaise = toPaise(o.total);
    receivedPaise = toPaise(b.amount);
  } catch {
    throw bad('Order/amount mismatch');
  }
  if (expectedPaise !== receivedPaise) throw bad('Order/amount mismatch');

  let outcome: { updated: boolean; duplicate: boolean; status: 'PAID' | 'FAILED' | 'REFUND_REQUIRED' | 'REFUNDED'; refundRequired: boolean; reconciliationReason?: string };
  try {
    outcome = await db.transaction(async (tx) => {
      const [orderRow] = await tx
        .select({ id: orders.id, status: orders.status })
        .from(orders)
        .where(eq(orders.id, o.id))
        .for('update');
      if (!orderRow) throw notFound('Order not found');

      const [existing] = await tx.select()
        .from(payments)
        .where(and(eq(payments.orderId, o.id), eq(payments.method, 'UPI')))
        .for('update');
      if (!existing) throw conflict('No UPI payment on this order', 'PAYMENT_FINAL');

      if (
        existing.gatewayRef === b.gatewayRef &&
        (existing.status === b.status ||
          (b.status === 'PAID' && (existing.status === 'REFUND_REQUIRED' || existing.status === 'REFUNDED')))
      ) {
        return {
          updated: false,
          duplicate: true,
          status: existing.status as 'PAID' | 'FAILED' | 'REFUND_REQUIRED' | 'REFUNDED',
          refundRequired: existing.status === 'REFUND_REQUIRED',
        };
      }
      if (
        b.status === 'FAILED' &&
        orderRow.status === 'CANCELLED' &&
        existing.status === 'FAILED' &&
        !existing.gatewayRef
      ) {
        return {
          updated: false,
          duplicate: true,
          status: 'FAILED' as const,
          refundRequired: false,
        };
      }
      if (existing.status !== 'PENDING') {
        throw conflict('Payment already recorded with different payment details', 'PAYMENT_FINAL');
      }
      if (existing.gatewayRef && (existing.gatewayRef.startsWith('order_') || existing.gatewayRef.startsWith('pay_'))) {
        throw conflict('Cannot modify a payment with an active Razorpay order', 'RAZORPAY_PAYMENT_ACTIVE');
      }

      const [dupRef] = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(and(eq(payments.gatewayRef, b.gatewayRef), ne(payments.orderId, o.id)));
      if (dupRef) {
        throw conflict('Payment reference is already linked to another order', 'DUPLICATE_PAYMENT_REF');
      }

      const [reservation] = await tx
        .select()
        .from(orderStockReservations)
        .where(eq(orderStockReservations.orderId, o.id))
        .for('update');

      let finalStatus: 'PAID' | 'FAILED' | 'REFUND_REQUIRED' = b.status;
      let reconciliationReason: string | undefined;
      if (b.status === 'PAID') {
        if (orderRow.status === 'CANCELLED') {
          finalStatus = 'REFUND_REQUIRED';
          reconciliationReason = 'ORDER_CANCELLED';
        } else if (!reservation) {
          finalStatus = 'REFUND_REQUIRED';
          reconciliationReason = 'RESERVATION_MISSING';
        } else if (reservation.status !== 'ACTIVE') {
          finalStatus = 'REFUND_REQUIRED';
          reconciliationReason = `RESERVATION_${reservation.status}`;
        } else if (reservation.expiresAt.getTime() <= Date.now()) {
          finalStatus = 'REFUND_REQUIRED';
          reconciliationReason = 'RESERVATION_EXPIRED';
        }
      }

      const upd = await tx.update(payments)
        .set({
          status: finalStatus,
          gatewayRef: b.gatewayRef,
          isDemo: false,
          paidAt: finalStatus === 'FAILED' ? null : new Date(),
        })
        .where(and(
          eq(payments.id, existing.id),
          eq(payments.status, 'PENDING'),
          or(isNull(payments.gatewayRef), sql`(${payments.gatewayRef} NOT LIKE 'order_%' AND ${payments.gatewayRef} NOT LIKE 'pay_%')`),
        ))
        .returning();
      if (!upd.length) {
        throw conflict('Payment already recorded with different payment details', 'PAYMENT_FINAL');
      }

      if (finalStatus === 'PAID') {
        await commitOrderStock(tx, o.id);
      } else if (finalStatus === 'FAILED') {
        if (reservation) await releaseOrderStock(tx, o.id);
      } else {
        await tx.insert(notifications).values({
          canteenId: o.canteenId,
          kind: 'PAYMENT_RECONCILIATION',
          title: `Refund required: ${o.orderNo}`,
          body: `UPI webhook captured payment ${b.gatewayRef} after ${reconciliationReason}. Manual refund/reconciliation is required.`,
        });
      }

      return {
        updated: true,
        duplicate: false,
        status: finalStatus,
        refundRequired: finalStatus === 'REFUND_REQUIRED',
        reconciliationReason,
      };
    });
  } catch (err) {
    if (isUniqueViolation(err, 'payment_gateway_ref_unique')) {
      throw conflict('Payment reference is already linked to another order', 'DUPLICATE_PAYMENT_REF');
    }
    throw err;
  }

  if (outcome.updated) {
    const [canteen] = await db.select({ collegeId: canteens.collegeId }).from(canteens).where(eq(canteens.id, o.canteenId));
    await audit(
      null,
      canteen?.collegeId ?? null,
      outcome.status === 'REFUND_REQUIRED' ? 'UPI_WEBHOOK_RECONCILIATION_REQUIRED' : 'UPI_WEBHOOK_PAYMENT_RECORDED',
      'order',
      o.id,
      {
        status: outcome.status,
        gatewayRef: b.gatewayRef,
        amountPaise: receivedPaise,
        ...(outcome.reconciliationReason ? { reason: outcome.reconciliationReason } : {}),
      },
    );
    emitToCanteen(o.canteenId, 'order:update', {
      orderId: o.id,
      payment: outcome.status,
      ...(outcome.refundRequired ? { refundRequired: true } : {}),
    });
    if (o.userId) {
      emitToUser(o.userId, 'order:update', {
        orderId: o.id,
        payment: outcome.status,
        ...(outcome.refundRequired ? { refundRequired: true } : {}),
      });
    }
  }
  res.json({
    ok: true,
    duplicate: outcome.duplicate,
    status: outcome.status,
    ...(outcome.refundRequired ? { refundRequired: true, reason: outcome.reconciliationReason } : {}),
  });
});

// ───── Razorpay Test Mode UPI Integration ─────
async function settleRazorpayPayment(params: {
  orderId: string;
  orderNo: string;
  targetStatus: 'PAID' | 'FAILED';
  razorpayPaymentId: string;
  razorpayOrderId: string;
  amountPaise: number;
  source: 'VERIFY' | 'WEBHOOK';
  actorUserId: string | null;
  collegeId: string | null;
  canteenId: string;
  orderUserId: string | null;
}) {
  let outcome: {
    updated: boolean;
    duplicate: boolean;
    status: 'PAID' | 'FAILED' | 'REFUND_REQUIRED' | 'REFUNDED';
    refundRequired: boolean;
    reconciliationReason?: string;
  };

  try {
    outcome = await db.transaction(async (tx) => {
      const [orderRow] = await tx
        .select({ id: orders.id, status: orders.status })
        .from(orders)
        .where(eq(orders.id, params.orderId))
        .for('update');
      if (!orderRow) throw notFound('Order not found');

      const [payment] = await tx
        .select()
        .from(payments)
        .where(and(eq(payments.orderId, params.orderId), eq(payments.method, 'UPI')))
        .for('update');
      if (!payment) throw notFound('UPI payment record not found for this order');

      if (
        payment.gatewayRef === params.razorpayPaymentId &&
        (payment.status === params.targetStatus ||
          (params.targetStatus === 'PAID' &&
            (payment.status === 'REFUND_REQUIRED' || payment.status === 'REFUNDED')))
      ) {
        return {
          updated: false,
          duplicate: true,
          status: payment.status as 'PAID' | 'FAILED' | 'REFUND_REQUIRED' | 'REFUNDED',
          refundRequired: payment.status === 'REFUND_REQUIRED',
        };
      }
      if (
        params.targetStatus === 'FAILED' &&
        orderRow.status === 'CANCELLED' &&
        payment.status === 'FAILED' &&
        (!payment.gatewayRef ||
          (payment.gatewayRef.startsWith('order_') && payment.gatewayRef === params.razorpayOrderId))
      ) {
        return {
          updated: false,
          duplicate: true,
          status: 'FAILED' as const,
          refundRequired: false,
        };
      }
      if (payment.status !== 'PENDING') {
        throw conflict('Payment already recorded with different payment details', 'PAYMENT_FINAL');
      }
      if (
        (params.source === 'VERIFY' && (!payment.gatewayRef || payment.gatewayRef !== params.razorpayOrderId)) ||
        (payment.gatewayRef &&
          payment.gatewayRef.startsWith('order_') &&
          payment.gatewayRef !== params.razorpayOrderId)
      ) {
        throw bad('Razorpay order ID does not match this order', 'ORDER_MISMATCH');
      }

      const [existingRef] = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(
          and(
            or(
              eq(payments.gatewayRef, params.razorpayPaymentId),
              eq(payments.gatewayRef, params.razorpayOrderId),
            ),
            ne(payments.orderId, params.orderId),
          ),
        );
      if (existingRef) {
        throw conflict('Payment reference is already linked to another order', 'DUPLICATE_PAYMENT_REF');
      }

      let finalStatus: 'PAID' | 'FAILED' | 'REFUND_REQUIRED' = params.targetStatus;
      let reconciliationReason: string | undefined;

      if (params.targetStatus === 'PAID') {
        const [reservation] = await tx
          .select()
          .from(orderStockReservations)
          .where(eq(orderStockReservations.orderId, params.orderId))
          .for('update');

        if (orderRow.status === 'CANCELLED') {
          finalStatus = 'REFUND_REQUIRED';
          reconciliationReason = 'ORDER_CANCELLED';
        } else if (!reservation) {
          finalStatus = 'REFUND_REQUIRED';
          reconciliationReason = 'RESERVATION_MISSING';
        } else if (reservation.status !== 'ACTIVE') {
          finalStatus = 'REFUND_REQUIRED';
          reconciliationReason = `RESERVATION_${reservation.status}`;
        } else if (reservation.expiresAt.getTime() <= Date.now()) {
          finalStatus = 'REFUND_REQUIRED';
          reconciliationReason = 'RESERVATION_EXPIRED';
        }
      }

      const upd = await tx
        .update(payments)
        .set({
          status: finalStatus,
          gatewayRef: params.razorpayPaymentId,
          isDemo: false,
          paidAt: finalStatus === 'FAILED' ? null : new Date(),
        })
        .where(and(eq(payments.id, payment.id), eq(payments.status, 'PENDING')))
        .returning();
      if (!upd.length) {
        throw conflict('Payment already recorded with different payment details', 'PAYMENT_FINAL');
      }

      if (finalStatus === 'PAID') {
        await commitOrderStock(tx, params.orderId);
      } else if (finalStatus === 'FAILED') {
        await releaseOrderStock(tx, params.orderId);
      } else {
        // Late capture after order cancellation or reservation expiry: preserve payment ref & flag for refund.
        await tx.insert(notifications).values({
          canteenId: params.canteenId,
          kind: 'PAYMENT_RECONCILIATION',
          title: `Refund required: ${params.orderNo}`,
          body: `Razorpay captured payment ${params.razorpayPaymentId} after ${reconciliationReason}. Manual refund/reconciliation is required.`,
        });
      }

      return {
        updated: true,
        duplicate: false,
        status: finalStatus,
        refundRequired: finalStatus === 'REFUND_REQUIRED',
        reconciliationReason,
      };
    });
  } catch (err) {
    if (isUniqueViolation(err, 'payment_gateway_ref_unique')) {
      throw conflict('Payment reference is already linked to another order', 'DUPLICATE_PAYMENT_REF');
    }
    throw err;
  }

  if (outcome.updated) {
    const action =
      outcome.status === 'REFUND_REQUIRED'
        ? 'RAZORPAY_PAYMENT_RECONCILIATION_REQUIRED'
        : outcome.status === 'PAID'
          ? 'RAZORPAY_PAYMENT_PAID'
          : 'RAZORPAY_PAYMENT_FAILED';
    await audit(params.actorUserId, params.collegeId, action, 'order', params.orderId, {
      provider: 'RAZORPAY',
      source: params.source,
      razorpayOrderId: params.razorpayOrderId,
      razorpayPaymentId: params.razorpayPaymentId,
      amountPaise: params.amountPaise,
      ...(outcome.reconciliationReason ? { reason: outcome.reconciliationReason } : {}),
    });
    emitToCanteen(params.canteenId, 'order:update', {
      orderId: params.orderId,
      payment: outcome.status,
      ...(outcome.refundRequired ? { refundRequired: true } : {}),
    });
    if (params.orderUserId) {
      emitToUser(params.orderUserId, 'order:update', {
        orderId: params.orderId,
        payment: outcome.status,
        ...(outcome.refundRequired ? { refundRequired: true } : {}),
      });
    }
  }

  return outcome;
}

// Initiate a Razorpay Test Mode order for an existing pending UPI order (concurrency-safe & idempotent).
ordersRouter.post('/orders/:id/payments/razorpay', optionalAuth, async (req, res) => {
  const o = await paymentActorCanAccess(req, req.params.id);
  const cfg = getRazorpayConfig();

  if (o.status === 'CANCELLED' || o.status === 'COLLECTED') {
    throw conflict(`Cannot initiate payment for ${o.status.toLowerCase()} order`, 'ORDER_NOT_PAYABLE');
  }

  const amountPaise = toPaise(o.total);
  const result = await db.transaction(async (tx) => {
    // Serialize concurrent initiation calls for the same order to prevent orphan Razorpay orders.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`rzp_init:${o.id}`}, 0))`);

    const [payment] = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.orderId, o.id), eq(payments.method, 'UPI')))
      .for('update');
    if (!payment) throw bad('Order does not have a UPI payment', 'NOT_UPI_ORDER');
    if (payment.status === 'PAID') throw conflict('Payment is already completed', 'PAYMENT_ALREADY_PAID');
    if (payment.status !== 'PENDING') throw conflict('Payment is no longer pending', 'PAYMENT_NOT_PENDING');

    const [reservation] = await tx
      .select()
      .from(orderStockReservations)
      .where(eq(orderStockReservations.orderId, o.id));
    if (reservation) {
      if (reservation.status !== 'ACTIVE') {
        throw conflict('Stock reservation is no longer active', 'RESERVATION_NOT_ACTIVE');
      }
      if (reservation.expiresAt.getTime() <= Date.now()) {
        throw conflict('Stock reservation has expired', 'RESERVATION_EXPIRED');
      }
    }

    if (payment.gatewayRef && payment.gatewayRef.startsWith('order_')) {
      return { razorpayOrderId: payment.gatewayRef, reused: true };
    }

    const rzpOrder = await createRazorpayOrder({
      amountPaise,
      receipt: o.orderNo,
      notes: { orderId: o.id, orderNo: o.orderNo, canteenId: o.canteenId },
    });

    try {
      const upd = await tx
        .update(payments)
        .set({ gatewayRef: rzpOrder.id, isDemo: false })
        .where(
          and(
            eq(payments.id, payment.id),
            eq(payments.status, 'PENDING'),
            or(isNull(payments.gatewayRef), sql`${payments.gatewayRef} NOT LIKE 'order_%'`),
          ),
        )
        .returning();
      if (!upd.length) {
        throw conflict('Payment is no longer pending', 'PAYMENT_NOT_PENDING');
      }
    } catch (err) {
      if (isUniqueViolation(err, 'payment_gateway_ref_unique')) {
        throw conflict('Razorpay order reference is already linked to another order', 'DUPLICATE_PAYMENT_REF');
      }
      throw err;
    }

    return { razorpayOrderId: rzpOrder.id, reused: false };
  });

  if (!result.reused) {
    const [canteen] = await db.select({ collegeId: canteens.collegeId }).from(canteens).where(eq(canteens.id, o.canteenId));
    await audit(req.user?.id ?? null, canteen?.collegeId ?? null, 'RAZORPAY_ORDER_CREATED', 'order', o.id, {
      provider: 'RAZORPAY',
      razorpayOrderId: result.razorpayOrderId,
      amountPaise,
    });
  }

  res.status(result.reused ? 200 : 201).json({
    provider: 'RAZORPAY',
    keyId: cfg.keyId,
    razorpayOrderId: result.razorpayOrderId,
    amount: amountPaise,
    currency: 'INR',
    orderId: o.id,
    orderNo: o.orderNo,
    isDemo: false,
    reused: result.reused,
  });
});

// Verify a Razorpay Checkout callback server-side via HMAC signature and Razorpay Payments API.
ordersRouter.post('/orders/:id/payments/razorpay/verify', optionalAuth, async (req, res) => {
  const o = await paymentActorCanAccess(req, req.params.id);
  const cfg = getRazorpayConfig();
  const b = z.object({
    razorpay_order_id: z.string().trim().regex(/^order_[A-Za-z0-9]+$/),
    razorpay_payment_id: z.string().trim().regex(/^pay_[A-Za-z0-9]+$/),
    razorpay_signature: z.string().trim().min(16).max(128),
    phone: z.string().optional(),
  }).parse(req.body);

  if (!verifyRazorpayPaymentSignature(b.razorpay_order_id, b.razorpay_payment_id, b.razorpay_signature, cfg.keySecret)) {
    throw unauthorized('Invalid Razorpay signature', 'INVALID_SIGNATURE');
  }

  const [payment] = await db
    .select()
    .from(payments)
    .where(and(eq(payments.orderId, o.id), eq(payments.method, 'UPI')));
  if (!payment) throw bad('Order does not have a UPI payment', 'NOT_UPI_ORDER');

  if (payment.status !== 'PENDING') {
    if (
      payment.gatewayRef === b.razorpay_payment_id &&
      (payment.status === 'PAID' ||
        payment.status === 'FAILED' ||
        payment.status === 'REFUND_REQUIRED' ||
        payment.status === 'REFUNDED')
    ) {
      return void res.json({
        ok: true,
        duplicate: true,
        status: payment.status,
        ...(payment.status === 'REFUND_REQUIRED' ? { refundRequired: true } : {}),
        order: await orderView(o.id, true),
      });
    }
    throw conflict('Payment already recorded with different payment details', 'PAYMENT_FINAL');
  }

  if (!payment.gatewayRef || payment.gatewayRef !== b.razorpay_order_id) {
    throw bad('Razorpay order ID does not match this order', 'ORDER_MISMATCH');
  }

  const amountPaise = toPaise(o.total);
  const rzpPayment = await fetchRazorpayPayment(b.razorpay_payment_id);
  if (rzpPayment.order_id !== b.razorpay_order_id) {
    throw bad('Payment does not belong to the specified Razorpay order', 'ORDER_MISMATCH');
  }
  if (rzpPayment.currency !== 'INR') {
    throw bad('Payment currency mismatch', 'CURRENCY_MISMATCH');
  }
  if (rzpPayment.amount !== amountPaise) {
    throw bad('Payment amount does not match order total', 'AMOUNT_MISMATCH');
  }

  let targetStatus: 'PAID' | 'FAILED';
  if (rzpPayment.status === 'captured') targetStatus = 'PAID';
  else if (rzpPayment.status === 'failed') targetStatus = 'FAILED';
  else throw conflict(`Payment is not finalized (status: ${rzpPayment.status})`, 'PAYMENT_NOT_FINAL');

  const [canteen] = await db.select({ collegeId: canteens.collegeId }).from(canteens).where(eq(canteens.id, o.canteenId));
  const outcome = await settleRazorpayPayment({
    orderId: o.id,
    orderNo: o.orderNo,
    targetStatus,
    razorpayPaymentId: b.razorpay_payment_id,
    razorpayOrderId: b.razorpay_order_id,
    amountPaise,
    source: 'VERIFY',
    actorUserId: req.user?.id ?? null,
    collegeId: canteen?.collegeId ?? null,
    canteenId: o.canteenId,
    orderUserId: o.userId ?? null,
  });

  res.json({
    ok: true,
    duplicate: outcome.duplicate,
    status: outcome.status,
    ...(outcome.refundRequired ? { refundRequired: true, reason: outcome.reconciliationReason } : {}),
    order: await orderView(o.id, true),
  });
});

// Razorpay webhook: raw body HMAC-SHA256 verified with RAZORPAY_WEBHOOK_SECRET.
ordersRouter.post('/payments/razorpay/webhook', express.raw({ type: '*/*', limit: '50kb' }), async (req, res) => {
  const secret = getRazorpayWebhookSecret();
  if (!secret) return void res.status(501).json({ error: 'Razorpay webhook not configured' });

  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  const sig = String(req.headers['x-razorpay-signature'] || '');
  if (!verifyRazorpayWebhookSignature(rawBody, sig, secret)) {
    throw unauthorized('Bad signature', 'BAD_SIGNATURE');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw bad('Invalid JSON payload', 'INVALID_JSON');
  }

  const envelope = z.object({ event: z.string().min(1) }).parse(parsedJson);
  if (envelope.event !== 'payment.captured' && envelope.event !== 'payment.failed') {
    return void res.json({ ok: true, ignored: true, event: envelope.event });
  }

  const body = z.object({
    event: z.enum(['payment.captured', 'payment.failed']),
    payload: z.object({
      payment: z.object({
        entity: z.object({
          id: z.string().trim().regex(/^pay_[A-Za-z0-9]+$/),
          order_id: z.string().trim().regex(/^order_[A-Za-z0-9]+$/),
          amount: z.number().int().positive(),
          currency: z.string().min(3).max(3),
          status: z.string().min(1),
          notes: z.record(z.string(), z.unknown()).optional(),
        }),
      }),
    }),
  }).parse(parsedJson);

  const entity = body.payload.payment.entity;
  const targetStatus: 'PAID' | 'FAILED' = body.event === 'payment.captured' ? 'PAID' : 'FAILED';
  if ((targetStatus === 'PAID' && entity.status !== 'captured') || (targetStatus === 'FAILED' && entity.status !== 'failed')) {
    throw bad('Webhook event does not match payment status', 'EVENT_STATUS_MISMATCH');
  }
  if (entity.currency !== 'INR') {
    throw bad('Payment currency mismatch', 'CURRENCY_MISMATCH');
  }

  let [payment] = await db
    .select()
    .from(payments)
    .where(and(eq(payments.method, 'UPI'), or(eq(payments.gatewayRef, entity.order_id), eq(payments.gatewayRef, entity.id))));

  let o: typeof orders.$inferSelect | undefined;
  if (payment) {
    [o] = await db.select().from(orders).where(eq(orders.id, payment.orderId));
  } else {
    const noteOrderId = typeof entity.notes?.orderId === 'string' ? entity.notes.orderId : undefined;
    const noteOrderNo = typeof entity.notes?.orderNo === 'string' ? entity.notes.orderNo : undefined;
    if (noteOrderId && z.string().uuid().safeParse(noteOrderId).success) {
      [o] = await db.select().from(orders).where(eq(orders.id, noteOrderId));
    } else if (noteOrderNo) {
      [o] = await db.select().from(orders).where(eq(orders.orderNo, noteOrderNo));
    }
    if (o) {
      [payment] = await db
        .select()
        .from(payments)
        .where(and(eq(payments.orderId, o.id), eq(payments.method, 'UPI')));
    }
  }

  if (!o || !payment) {
    throw notFound('Order not found for Razorpay payment');
  }

  const amountPaise = toPaise(o.total);
  if (entity.amount !== amountPaise) {
    throw bad('Payment amount does not match order total', 'AMOUNT_MISMATCH');
  }

  const [canteen] = await db.select({ collegeId: canteens.collegeId }).from(canteens).where(eq(canteens.id, o.canteenId));
  const outcome = await settleRazorpayPayment({
    orderId: o.id,
    orderNo: o.orderNo,
    targetStatus,
    razorpayPaymentId: entity.id,
    razorpayOrderId: entity.order_id,
    amountPaise,
    source: 'WEBHOOK',
    actorUserId: null,
    collegeId: canteen?.collegeId ?? null,
    canteenId: o.canteenId,
    orderUserId: o.userId ?? null,
  });

  res.json({
    ok: true,
    duplicate: outcome.duplicate,
    status: outcome.status,
    ...(outcome.refundRequired ? { refundRequired: true, reason: outcome.reconciliationReason } : {}),
    orderNo: o.orderNo,
  });
});

// ───── staff: counter / cashier ─────
ordersRouter.post('/canteens/:id/counter-orders', requireAuth, async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, 'canBill');
  const b = z.object({ items: itemsSchema, paymentMethod: z.enum(['CASH', 'UPI']), customerName: z.string().trim().max(80).optional(), customerPhone: phone.optional(), recordPaid: z.boolean().default(false), upiReference: optionalRef }).parse(req.body);
  const o = await placeOrder({
    canteenId: c.id,
    items: b.items,
    paymentMethod: b.paymentMethod,
    type: 'WALKIN',
    createdByStaffId: req.user!.id,
    guest: { name: b.customerName || 'Walk-in', phone: b.customerPhone || '0000000000' },
    idempotencyKey: idempotencyKey(req),
    idempotencyExtra: { recordPaid: b.recordPaid, upiReference: b.upiReference ?? null },
    afterCreate: b.recordPaid
      ? async (tx, orderId) => {
          try {
            const upd = await tx.update(payments)
              .set({
                status: 'PAID',
                paidAt: new Date(),
                recordedById: req.user!.id,
                isDemo: false,
                gatewayRef: b.upiReference,
              })
              .where(and(eq(payments.orderId, orderId), eq(payments.status, 'PENDING')))
              .returning();
            if (!upd.length) {
              throw conflict('Payment already recorded', 'PAYMENT_FINAL');
            }
            await commitOrderStock(tx, orderId);
          } catch (err) {
            if (isUniqueViolation(err, 'payment_gateway_ref_unique')) {
              throw conflict('Payment reference is already linked to another order', 'DUPLICATE_PAYMENT_REF');
            }
            throw err;
          }
        }
      : undefined,
  });
  if (o.created) emitToCanteen(c.id, 'order:new', { orderId: o.id, orderNo: o.orderNo });
  res.status(201).json(await orderView(o.id, true));
});

ordersRouter.post('/orders/:id/payment', requireAuth, async (req, res) => {
  const [o] = await db.select().from(orders).where(eq(orders.id, req.params.id));
  if (!o) throw notFound('Order not found');
  await canteenAccess(req.user!, o.canteenId, 'canBill');
  const b = z.object({ status: z.enum(['PAID', 'FAILED']), reference: optionalRef }).parse(req.body);
  let outcome: { status: 'PAID' | 'FAILED' | 'REFUND_REQUIRED'; refundRequired: boolean; reconciliationReason?: string };
  try {
    outcome = await db.transaction(async (tx) => {
      const [orderRow] = await tx
        .select({ id: orders.id, status: orders.status })
        .from(orders)
        .where(eq(orders.id, o.id))
        .for('update');
      if (!orderRow) throw notFound('Order not found');

      const [existing] = await tx
        .select()
        .from(payments)
        .where(eq(payments.orderId, o.id))
        .for('update');
      if (!existing) throw notFound('Payment not found');
      if (existing.status !== 'PENDING') {
        throw conflict('Payment already recorded', 'PAYMENT_FINAL');
      }
      if (
        existing.method === 'UPI' &&
        existing.gatewayRef &&
        (existing.gatewayRef.startsWith('order_') || existing.gatewayRef.startsWith('pay_'))
      ) {
        throw conflict('Cannot manually overwrite an initiated Razorpay payment', 'RAZORPAY_PAYMENT_ACTIVE');
      }

      const [reservation] = await tx
        .select()
        .from(orderStockReservations)
        .where(eq(orderStockReservations.orderId, o.id))
        .for('update');

      let finalStatus: 'PAID' | 'FAILED' | 'REFUND_REQUIRED' = b.status;
      let reconciliationReason: string | undefined;
      if (b.status === 'PAID') {
        if (orderRow.status === 'CANCELLED') {
          finalStatus = 'REFUND_REQUIRED';
          reconciliationReason = 'ORDER_CANCELLED';
        } else if (!reservation) {
          finalStatus = 'REFUND_REQUIRED';
          reconciliationReason = 'RESERVATION_MISSING';
        } else if (reservation.status !== 'ACTIVE') {
          finalStatus = 'REFUND_REQUIRED';
          reconciliationReason = `RESERVATION_${reservation.status}`;
        } else if (reservation.expiresAt.getTime() <= Date.now()) {
          finalStatus = 'REFUND_REQUIRED';
          reconciliationReason = 'RESERVATION_EXPIRED';
        }
      }

      const upd = await tx.update(payments)
        .set({
          status: finalStatus,
          paidAt: finalStatus === 'FAILED' ? null : new Date(),
          recordedById: req.user!.id,
          isDemo: false,
          gatewayRef: b.reference,
        })
        .where(and(
          eq(payments.id, existing.id),
          eq(payments.status, 'PENDING'),
          or(isNull(payments.gatewayRef), sql`(${payments.gatewayRef} NOT LIKE 'order_%' AND ${payments.gatewayRef} NOT LIKE 'pay_%')`),
        ))
        .returning();

      if (!upd.length) {
        throw conflict('Payment already recorded', 'PAYMENT_FINAL');
      }

      if (finalStatus === 'PAID') {
        await commitOrderStock(tx, o.id);
      } else if (finalStatus === 'FAILED') {
        if (reservation) await releaseOrderStock(tx, o.id);
      } else {
        await tx.insert(notifications).values({
          canteenId: o.canteenId,
          kind: 'PAYMENT_RECONCILIATION',
          title: `Refund required: ${o.orderNo}`,
          body: `Manual payment recorded (${b.reference ?? 'no ref'}) after ${reconciliationReason}. Manual refund/reconciliation is required.`,
        });
      }

      return {
        status: finalStatus,
        refundRequired: finalStatus === 'REFUND_REQUIRED',
        reconciliationReason,
      };
    });
  } catch (err) {
    if (isUniqueViolation(err, 'payment_gateway_ref_unique')) {
      throw conflict('Payment reference is already linked to another order', 'DUPLICATE_PAYMENT_REF');
    }
    throw err;
  }

  await audit(
    req.user!.id,
    req.user!.collegeId,
    outcome.status === 'REFUND_REQUIRED' ? 'PAYMENT_RECONCILIATION_REQUIRED' : 'PAYMENT_RECORDED',
    'order',
    o.id,
    {
      status: outcome.status,
      ...(b.reference ? { reference: b.reference } : {}),
      ...(outcome.reconciliationReason ? { reason: outcome.reconciliationReason } : {}),
    },
  );
  emitToCanteen(o.canteenId, 'order:update', {
    orderId: o.id,
    payment: outcome.status,
    ...(outcome.refundRequired ? { refundRequired: true } : {}),
  });
  if (o.userId) {
    emitToUser(o.userId, 'order:update', {
      orderId: o.id,
      payment: outcome.status,
      ...(outcome.refundRequired ? { refundRequired: true } : {}),
    });
  }
  res.json(await orderView(o.id, true));
});

ordersRouter.get('/canteens/:id/orders', requireAuth, async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, ['canBill', 'canKitchen', 'canCollect']);
  const q = z.object({ status: z.string().optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), search: z.string().max(40).optional() }).parse(req.query);
  const statuses = q.status?.split(',').filter((s) => (schema.orderStatus.enumValues as readonly string[]).includes(s)) as any[] | undefined;
  const day = q.date ?? todayStr();
  const rows = await db.select({ id: orders.id }).from(orders).where(and(eq(orders.canteenId, c.id),
    statuses?.length ? inArray(orders.status, statuses) : undefined,
    q.date || !statuses?.length ? sql`(${orders.placedAt} at time zone ${process.env.APP_TZ || 'Asia/Kolkata'})::date = ${day}` : undefined,
    q.search ? or(ilike(orders.orderNo, `%${q.search}%`), ilike(orders.guestName, `%${q.search}%`)) : undefined)).orderBy(desc(orders.placedAt)).limit(200);
  res.json(await Promise.all(rows.map((r) => orderView(r.id, true))));
});

ordersRouter.post('/orders/:id/status', requireAuth, async (req, res) => {
  const { status } = z.object({ status: z.enum(['ACCEPTED', 'PREPARING', 'READY']) }).parse(req.body);
  const [o] = await db.select().from(orders).where(eq(orders.id, req.params.id));
  if (!o) throw notFound('Order not found');
  await canteenAccess(req.user!, o.canteenId, ['canKitchen', 'canBill']);
  await advanceOrder(o.id, o.canteenId, status, req.user!.id);
  emitToCanteen(o.canteenId, 'order:update', { orderId: o.id, status });
  if (o.userId) emitToUser(o.userId, 'order:update', { orderId: o.id, status });
  res.json(await orderView(o.id, true));
});

// ───── collection ─────
const tokenBody = z.object({ token: z.string().trim().min(4).max(64) });
async function collectionGuard(req: any, canteenId: string, raw: string) {
  try { return await canteenAccess(req.user!, canteenId, 'canCollect'); }
  catch (e: any) {
    // Unauthorised staff: reject and log, token is NOT consumed (never even looked up).
    await logAttempt(req.user?.id ?? null, canteenId, normaliseToken(raw), 'UNAUTHORISED');
    throw Object.assign(e, { collectionResult: 'UNAUTHORISED' });
  }
}
const pub = (r: any) => ({
  result: r.result,
  ...(r.reason && r.result !== 'WRONG_CANTEEN' ? { reason: r.reason } : {}),
  ...(r.scheduleDate && r.result !== 'WRONG_CANTEEN' ? { scheduleDate: r.scheduleDate } : {}),
  ...(r.closingTime && r.result !== 'WRONG_CANTEEN' ? { closingTime: r.closingTime } : {}),
  order: r.order && r.result !== 'WRONG_CANTEEN' ? { id: r.order.id, orderNo: r.order.orderNo, status: r.order.status } : undefined,
});

ordersRouter.post('/canteens/:id/collection/verify', requireAuth, async (req, res) => {
  const { token } = tokenBody.parse(req.body);
  await collectionGuard(req, req.params.id, token);
  await enforceCollectionRateLimit(req.user!.id, req.params.id, req.ip);
  const r = await verifyToken(req.user!.id, req.params.id, token);
  if (r.result !== 'INVALID_TOKEN' && r.result !== 'WRONG_CANTEEN') {
    await releaseCollectionAttempt(req.user!.id, req.params.id, req.ip);
  }
  res.status(r.result === 'SUCCESS' ? 200 : 422).json({ ...pub(r), valid: r.result === 'SUCCESS', details: r.order && r.result !== 'WRONG_CANTEEN' ? await orderView(r.order.id, false) : undefined });
});

ordersRouter.post('/canteens/:id/collection/confirm', requireAuth, async (req, res) => {
  const { token } = tokenBody.parse(req.body);
  await collectionGuard(req, req.params.id, token);
  await enforceCollectionRateLimit(req.user!.id, req.params.id, req.ip);
  const r = await confirmCollection(req.user!.id, req.params.id, token);
  if (r.result !== 'INVALID_TOKEN' && r.result !== 'WRONG_CANTEEN') {
    await releaseCollectionAttempt(req.user!.id, req.params.id, req.ip);
  }
  if (r.result === 'SUCCESS') { emitToCanteen(req.params.id, 'order:update', { orderId: r.order!.id, status: 'COLLECTED' }); if (r.order!.userId) emitToUser(r.order!.userId, 'order:update', { orderId: r.order!.id, status: 'COLLECTED' }); }
  res.status(r.result === 'SUCCESS' ? 200 : 422).json({ ...pub(r), collected: r.result === 'SUCCESS' });
});

ordersRouter.get('/canteens/:id/collection/ready', requireAuth, async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, 'canCollect');
  const rows = await db.select({ id: orders.id }).from(orders).where(and(eq(orders.canteenId, c.id), eq(orders.status, 'READY'))).orderBy(orders.readyAt);
  res.json(await Promise.all(rows.map((r) => orderView(r.id, true))));
});

ordersRouter.get('/canteens/:id/collection/history', requireAuth, async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, 'canCollect');
  res.json(await db.select({ log: collectionHistoryLogFields, staffName: users.fullName }).from(collectionLogs).leftJoin(users, eq(users.id, collectionLogs.staffId))
    .where(eq(collectionLogs.canteenId, c.id)).orderBy(desc(collectionLogs.createdAt)).limit(100));
});

ordersRouter.post('/orders/:id/feedback', requireAuth, async (req, res) => {
  const b = z.object({ rating: z.number().int().min(1).max(5), comment: z.string().max(500).optional() }).parse(req.body);
  const [o] = await db.select().from(orders).where(and(eq(orders.id, req.params.id), eq(orders.userId, req.user!.id)));
  if (!o) throw notFound('Order not found');
  if (o.status !== 'COLLECTED') throw conflict('You can review after collecting the order');
  const [existing] = await db.select({ id: schema.feedback.id })
    .from(schema.feedback)
    .where(and(eq(schema.feedback.orderId, o.id), eq(schema.feedback.userId, req.user!.id)));
  if (existing) throw conflict('Feedback already submitted for this order', 'DUPLICATE_FEEDBACK');
  let created: typeof schema.feedback.$inferSelect;
  try {
    [created] = await db.insert(schema.feedback).values({ orderId: o.id, userId: req.user!.id, ...b }).returning();
  } catch (err) {
    if (isUniqueViolation(err, 'feedback_order_user_unique')) {
      throw conflict('Feedback already submitted for this order', 'DUPLICATE_FEEDBACK');
    }
    throw err;
  }
  res.status(201).json({ ok: true, feedback: created });
});
