 import crypto from 'node:crypto';
import { and, eq, sql, inArray } from 'drizzle-orm';
import { db, schema, type Tx } from '../db/index.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { newTokenCode, todayStr } from '../lib/util.js';
import { notifyLowStock, reserveOrderStock, releaseOrderStock } from './stock.js';

const {
  foodItems, orders, orderItems, payments, collectionTokens, stationOrders, stockTransactions,
  canteens, dailyMenuItems, dailyMenus, orderStockReservations, canteenDailyQueues, orderIdempotency,
} = schema;

export interface PlaceOrderInput {
  canteenId: string;
  items: { foodItemId: string; quantity: number }[];
  paymentMethod: 'CASH' | 'UPI';
  type: 'PREBOOK' | 'WALKIN' | 'GUEST';
  pickupTime?: Date | null;
  notes?: string;
  userId?: string | null;
  guest?: { name: string; phone: string };
  createdByStaffId?: string;
  /** Optional key from the browser; a repeated request returns the original order. */
  idempotencyKey?: string;
  /** Extra values that must match on a repeated request (for example recordPaid). */
  idempotencyExtra?: unknown;
}

/**
 * Creates an order in one transaction: menu check, atomic food stock take,
 * daily queue number, ingredient reservation, payment and token.
 * Any failure rolls back every step.
 */
export async function placeOrder(p: PlaceOrderInput) {
  const merged = new Map<string, number>();
  for (const i of p.items) {
    if (!Number.isInteger(i.quantity) || i.quantity < 1 || i.quantity > 20) throw bad('Quantity must be 1-20');
    merged.set(i.foodItemId, (merged.get(i.foodItemId) ?? 0) + i.quantity);
  }
  for (const quantity of merged.values()) {
    if (quantity < 1 || quantity > 20) throw bad('Quantity must be 1-20');
  }
  if (!merged.size) throw bad('Cart is empty');
  // Sorted order keeps row locks consistent across concurrent orders, which avoids deadlocks.
  const lines = [...merged].sort(([a], [b]) => (a < b ? -1 : 1));

  const requestHash = p.idempotencyKey
    ? crypto.createHash('sha256').update(JSON.stringify({
      canteenId: p.canteenId,
      items: lines,
      paymentMethod: p.paymentMethod,
      type: p.type,
      pickupTime: p.pickupTime?.toISOString() ?? null,
      notes: p.notes ?? null,
      userId: p.userId ?? null,
      guest: p.guest ?? null,
      createdByStaffId: p.createdByStaffId ?? null,
      extra: p.idempotencyExtra ?? null,
    })).digest('hex')
    : '';

  return db.transaction(async (tx) => {
    if (p.idempotencyKey) {
      const inserted = await tx.insert(orderIdempotency).values({
        idempotencyKey: p.idempotencyKey,
        requestHash,
      }).onConflictDoNothing().returning();

      if (!inserted.length) {
        const [existing] = await tx.select().from(orderIdempotency)
          .where(eq(orderIdempotency.idempotencyKey, p.idempotencyKey));
        if (!existing) throw conflict('Idempotency key could not be resolved', 'IDEMPOTENCY_ERROR');
        if (existing.requestHash !== requestHash) {
          throw conflict('Idempotency key was used with different order details', 'IDEMPOTENCY_MISMATCH');
        }
        if (!existing.orderId) throw conflict('Idempotency request is still pending', 'IDEMPOTENCY_PENDING');

        const [order] = await tx.select().from(orders).where(eq(orders.id, existing.orderId));
        if (!order) throw notFound('Original order not found');
        const [token] = await tx.select().from(collectionTokens).where(eq(collectionTokens.orderId, order.id));
        return { ...order, tokenCode: token?.tokenCode ?? '', created: false };
      }
    }

    const [canteen] = await tx.select().from(canteens).where(eq(canteens.id, p.canteenId));
    if (!canteen || !canteen.isActive) throw notFound('Canteen not available');
    if (!canteen.isOpen) throw conflict('Canteen is currently closed', 'CANTEEN_CLOSED');

    const today = todayStr();
    let subtotal = 0;
    const rows: { food: typeof foodItems.$inferSelect; qty: number; unit: number; line: number; after: number }[] = [];
    const lowAlerts: [string, number, number][] = [];

    for (const [foodItemId, qty] of lines) {
      const [menuItem] = await tx.select({ id: dailyMenuItems.id }).from(dailyMenuItems)
        .innerJoin(dailyMenus, eq(dailyMenus.id, dailyMenuItems.dailyMenuId))
        .where(and(
          eq(dailyMenus.canteenId, p.canteenId),
          eq(dailyMenus.menuDate, today),
          eq(dailyMenus.isPublished, true),
          eq(dailyMenuItems.foodItemId, foodItemId),
        ));
      if (!menuItem) throw conflict(`Item is not available in today's published menu`, 'ITEM_UNAVAILABLE');

      const [food] = await tx.select().from(foodItems)
        .where(and(eq(foodItems.id, foodItemId), eq(foodItems.canteenId, p.canteenId)));
      if (!food || !food.isPublished) throw conflict('Item is not available in this canteen', 'ITEM_UNAVAILABLE');

      const reserved = await tx.update(foodItems)
        .set({ availableQty: sql`${foodItems.availableQty} - ${qty}` })
        .where(and(
          eq(foodItems.id, foodItemId),
          eq(foodItems.canteenId, p.canteenId),
          eq(foodItems.isPublished, true),
          eq(foodItems.isSoldOut, false),
          sql`${foodItems.availableQty} >= ${qty}`,
        ))
        .returning({ qty: foodItems.availableQty, threshold: foodItems.lowStockThreshold, name: foodItems.name });

      if (!reserved.length) throw conflict(`${food.name} is sold out or has insufficient stock`, 'INSUFFICIENT_STOCK');

      const after = reserved[0].qty;
      if ((after <= reserved[0].threshold && after + qty > reserved[0].threshold) || after === 0) {
        lowAlerts.push([food.name, after, reserved[0].threshold]);
      }
      const unit = Number(food.price);
      const line = unit * qty;
      subtotal += line;
      rows.push({ food, qty, unit, line, after });
    }

    const [{ n }] = (await tx.execute(sql`select nextval('order_no_seq') as n`)).rows as any[];
    const orderNo = `AAA-${today.replace(/-/g, '').slice(2)}-${n}`;

    // Daily queue number for this canteen: 1, 2, 3 and so on, reset each day.
    const [queue] = await tx.insert(canteenDailyQueues).values({
      canteenId: p.canteenId,
      queueDate: today,
      lastNumber: 1,
    }).onConflictDoUpdate({
      target: [canteenDailyQueues.canteenId, canteenDailyQueues.queueDate],
      set: { lastNumber: sql`${canteenDailyQueues.lastNumber} + 1` },
    }).returning({ queueNumber: canteenDailyQueues.lastNumber });

    const [order] = await tx.insert(orders).values({
      orderNo,
      canteenId: p.canteenId,
      userId: p.userId ?? null,
      guestName: p.guest?.name,
      guestPhone: p.guest?.phone,
      queueDate: today,
      queueNumber: queue.queueNumber,
      type: p.type,
      pickupTime: p.pickupTime ?? null,
      subtotal: subtotal.toFixed(2),
      total: subtotal.toFixed(2),
      notes: p.notes,
      createdByStaffId: p.createdByStaffId,
    }).returning();

    await tx.insert(orderItems).values(rows.map((r) => ({
      orderId: order.id,
      foodItemId: r.food.id,
      nameSnapshot: r.food.name,
      unitPrice: r.unit.toFixed(2),
      quantity: r.qty,
      lineTotal: r.line.toFixed(2),
    })));

    await reserveOrderStock(tx, order.id);

    for (const r of rows) {
      await tx.insert(stockTransactions).values({
        canteenId: p.canteenId,
        foodItemId: r.food.id,
        type: 'RESERVED',
        quantity: String(r.qty),
        balanceAfter: String(r.after),
        referenceId: order.id,
        userId: p.userId ?? p.createdByStaffId ?? null,
      });
    }

    await tx.insert(payments).values({
      orderId: order.id,
      method: p.paymentMethod,
      status: 'PENDING',
      amount: subtotal.toFixed(2),
      isDemo: p.paymentMethod === 'UPI',
    });

    await tx.insert(stationOrders).values([
      { orderId: order.id, station: 'KITCHEN' },
      { orderId: order.id, station: 'COUNTER' },
    ]);

    let tokenCode = '';
    for (let i = 0; i < 8 && !tokenCode; i++) {
      const code = newTokenCode();
      const ins = await tx.insert(collectionTokens)
        .values({ orderId: order.id, canteenId: p.canteenId, tokenCode: code })
        .onConflictDoNothing()
        .returning();
      if (ins.length) tokenCode = code;
    }
    if (!tokenCode) throw new Error('Could not allocate token');

    for (const [name, qty, thr] of lowAlerts) {
      await notifyLowStock(tx, p.canteenId, name, qty, thr);
    }

    if (p.idempotencyKey) {
      await tx.update(orderIdempotency).set({ orderId: order.id })
        .where(eq(orderIdempotency.idempotencyKey, p.idempotencyKey));
    }

    return { ...order, tokenCode, created: true };
  });
}

/**
 * Kitchen status moves. "Start preparing" is allowed from PLACED or ACCEPTED,
 * so the kitchen does not need a separate Accept step.
 */
const NEXT: Record<'ACCEPTED' | 'PREPARING' | 'READY', { from: string[]; ts: 'acceptedAt' | 'preparingAt' | 'readyAt' }> = {
  ACCEPTED: { from: ['PLACED'], ts: 'acceptedAt' },
  PREPARING: { from: ['PLACED', 'ACCEPTED'], ts: 'preparingAt' },
  READY: { from: ['PREPARING'], ts: 'readyAt' },
};

/** Atomic compare-and-set status change. */
export async function advanceOrder(
  orderId: string,
  canteenId: string,
  to: 'ACCEPTED' | 'PREPARING' | 'READY',
  staffId: string,
) {
  const t = NEXT[to];
  return db.transaction(async (tx) => {
    const [o] = await tx.update(orders)
      .set({ status: to as any, [t.ts]: new Date() })
      .where(and(
        eq(orders.id, orderId),
        eq(orders.canteenId, canteenId),
        inArray(orders.status, t.from as any),
      ))
      .returning();
    if (!o) throw conflict(`Order cannot move to ${to} from its current status`, 'BAD_TRANSITION');

    await tx.update(stationOrders)
      .set({ status: to as any, updatedById: staffId, updatedAt: new Date() })
      .where(and(eq(stationOrders.orderId, orderId), eq(stationOrders.station, 'KITCHEN')));
    return o;
  });
}

/**
 * Cancels a PLACED or ACCEPTED order, voids its token and returns reserved stock.
 * Uses the reservation record when present; older orders fall back to direct restock.
 */
export async function cancelOrder(orderId: string, canteenId: string, userId: string | null) {
  return db.transaction(async (tx) => {
    const [o] = await tx.update(orders)
      .set({ status: 'CANCELLED', cancelledAt: new Date() })
      .where(and(
        eq(orders.id, orderId),
        eq(orders.canteenId, canteenId),
        inArray(orders.status, ['PLACED', 'ACCEPTED']),
      ))
      .returning();
    if (!o) throw conflict('Order can no longer be cancelled', 'BAD_TRANSITION');

    await tx.update(collectionTokens)
      .set({ status: 'CANCELLED' })
      .where(and(eq(collectionTokens.orderId, orderId), eq(collectionTokens.status, 'ACTIVE')));

    await tx.update(payments)
      .set({
        status: sql`case when ${payments.status} = 'PAID' then 'REFUNDED'::payment_status else 'FAILED'::payment_status end` as any,
      })
      .where(eq(payments.orderId, orderId));

    const [reservation] = await tx.select().from(orderStockReservations)
      .where(eq(orderStockReservations.orderId, orderId));

    if (reservation) {
      await releaseOrderStock(tx, orderId);
    } else {
      const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, orderId));
      for (const it of items) {
        const [f] = await tx.update(foodItems)
          .set({ availableQty: sql`${foodItems.availableQty} + ${it.quantity}` })
          .where(eq(foodItems.id, it.foodItemId))
          .returning();
        if (f) {
          await tx.insert(stockTransactions).values({
            canteenId,
            foodItemId: it.foodItemId,
            type: 'RELEASED',
            quantity: String(it.quantity),
            balanceAfter: String(f.availableQty),
            referenceId: orderId,
            userId,
          });
        }
      }
    }

    return o;
  });
}

export type { Tx };