import { Router } from 'express';
import { z } from 'zod';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { and, eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { bad, conflict, forbidden, notFound } from '../lib/errors.js';
import { placeOrder } from '../services/orders.js';
import { commitOrderStock } from '../services/stock.js';
import { emitToCanteen } from '../realtime.js';

const { orders, orderItems, payments, collectionTokens, canteens } = schema;
export const guestRouter = Router();

const phoneSchema = z.string().trim().regex(/^[+\d][\d\s-]{7,14}$/, 'Invalid phone');
const itemsSchema = z.array(z.object({ foodItemId: z.string().uuid(), quantity: z.number().int().min(1).max(20) })).min(1).max(30);
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

function last10Digits(p: string) {
  const digits = p.replace(/\D/g, '');
  return digits.slice(-10);
}

function isExpired(placedAt: Date | string) {
  return Date.now() - new Date(placedAt).getTime() > TWENTY_FOUR_HOURS_MS;
}

const GUEST_STEPS = ['Pending Payment', 'Preparing', 'Ready for Pickup', 'Completed'];

function guestStatusMeta(status: string, payment?: any) {
  if (status === 'CANCELLED') return { statusLabel: 'Cancelled', step: 0 };
  if (status === 'COLLECTED') return { statusLabel: 'Completed', step: 3 };
  if (status === 'READY') return { statusLabel: 'Ready for Pickup', step: 2 };
  if (status === 'PREPARING' || status === 'ACCEPTED') return { statusLabel: 'Preparing', step: 1 };
  if (payment?.method === 'UPI' && payment?.status === 'PENDING') return { statusLabel: 'Pending Payment', step: 0 };
  return { statusLabel: 'Pending Payment', step: 0 };
}

async function guestOrderView(orderId: string) {
  const [o] = await db
    .select({ o: orders, canteenName: canteens.name })
    .from(orders)
    .innerJoin(canteens, eq(canteens.id, orders.canteenId))
    .where(eq(orders.id, orderId));
  if (!o) throw notFound('No matching order');
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  const [payment] = await db.select().from(payments).where(eq(payments.orderId, orderId));
  const [tok] = await db.select().from(collectionTokens).where(eq(collectionTokens.orderId, orderId));
  const { statusLabel, step } = guestStatusMeta(o.o.status, payment);
  const view: any = {
    ...o.o,
    canteenName: o.canteenName,
    statusLabel,
    step,
    steps: GUEST_STEPS,
    items,
    payment: payment && { ...payment, label: payment.isDemo ? 'DEMO payment (not a real transaction)' : undefined },
    tokenStatus: tok?.status,
  };
  if (tok) {
    view.tokenCode = tok.tokenCode;
    view.qr = await QRCode.toDataURL(`AAAC:${tok.tokenCode}`, { margin: 1, width: 240 });
  }
  if (payment?.method === 'UPI' && payment?.status === 'PENDING') {
    view.upiQr = await QRCode.toDataURL(`upi://pay?pa=aaacanteen@upi&pn=AAACanteen&am=${o.o.total}&tn=${o.o.orderNo}`, { margin: 1, width: 220 });
  }
  return view;
}

guestRouter.post('/guest/orders', async (req, res) => {
  const b = z.object({
    canteenId: z.string().uuid(),
    items: itemsSchema,
    paymentMethod: z.enum(['CASH', 'UPI']),
    guestName: z.string().trim().min(2).max(80),
    guestPhone: phoneSchema,
    pickupTime: z.string().datetime().optional(),
    guestSessionId: z.string().optional(),
  }).parse(req.body);

  if (b.pickupTime && b.paymentMethod !== 'UPI') {
    throw bad('Pre-booking is only available with UPI payment', 'PREBOOK_GPAY_ONLY');
  }

  const [c] = await db.select().from(canteens).where(eq(canteens.id, b.canteenId));
  if (!c) throw notFound('Canteen not found');

  const pickup = b.pickupTime ? new Date(b.pickupTime) : null;
  if (pickup && pickup.getTime() < Date.now() - 60e3) throw bad('Pickup time is in the past');

  const o = await placeOrder({
    canteenId: b.canteenId,
    items: b.items,
    paymentMethod: b.paymentMethod,
    type: 'GUEST',
    pickupTime: pickup,
    userId: null,
    guest: { name: b.guestName, phone: b.guestPhone },
  });

  const slug = crypto.randomBytes(9).toString('base64url');
  await db.update(orders).set({ trackingSlug: slug }).where(eq(orders.id, o.id));
  const [tok] = await db.select().from(collectionTokens).where(eq(collectionTokens.orderId, o.id));

  emitToCanteen(o.canteenId, 'order:new', { orderId: o.id, orderNo: o.orderNo });
  emitToCanteen(o.canteenId, 'stock:update', { canteenId: o.canteenId });

  res.status(201).json({ slug, orderNo: o.orderNo, tokenCode: tok?.tokenCode ?? null });
});

guestRouter.get('/guest/track', async (req, res) => {
  const { orderNo, phone } = z.object({
    orderNo: z.string().min(3),
    phone: phoneSchema,
  }).parse(req.query);

  const [o] = await db.select().from(orders).where(eq(orders.orderNo, orderNo.trim()));
  if (!o || !o.guestPhone || last10Digits(o.guestPhone) !== last10Digits(phone) || isExpired(o.placedAt)) {
    throw notFound('No matching order');
  }
  res.json(await guestOrderView(o.id));
});

guestRouter.get('/guest/track/:slug', async (req, res) => {
  const [o] = await db.select().from(orders).where(eq(orders.trackingSlug, req.params.slug));
  if (!o || isExpired(o.placedAt)) {
    throw notFound('No matching order');
  }
  res.json(await guestOrderView(o.id));
});

guestRouter.post('/guest/track/:slug/demo-pay', async (req, res) => {
  if (process.env.DEMO_PAYMENTS === 'false') throw forbidden('Demo payments are disabled', 'DEMO_DISABLED');
  const [o] = await db.select().from(orders).where(eq(orders.trackingSlug, req.params.slug));
  if (!o || isExpired(o.placedAt)) throw notFound('No matching order');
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
  emitToCanteen(o.canteenId, 'order:update', { orderId: o.id, payment: 'PAID' });
  res.json({ demo: true, order: await guestOrderView(o.id) });
});
