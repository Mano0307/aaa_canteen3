 import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/index.js';

const { users, userRoles, roles, notifications } = schema;

const CUSTOMER_ROLES = ['STUDENT', 'TEACHER', 'GUEST'] as const;

/** Active students, teachers and guest accounts of one college. */
async function customerIds(collegeId: string): Promise<string[]> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(and(
      eq(users.collegeId, collegeId),
      eq(users.status, 'ACTIVE'),
      inArray(roles.code, [...CUSTOMER_ROLES]),
    ));
  return [...new Set(rows.map((r) => r.id))];
}

/** Active staff accounts of one canteen who hold a given role. */
async function staffIdsForCanteen(canteenId: string, staffRole: 'KITCHEN' | 'FOOD_COUNTER'): Promise<string[]> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(and(
      eq(users.assignedCanteenId, canteenId),
      eq(users.status, 'ACTIVE'),
      eq(roles.code, staffRole),
    ));
  return [...new Set(rows.map((r) => r.id))];
}

/** Every customer of the college gets "Today's menu updated" when an item is newly published. */
export async function notifyMenuPublished(
  collegeId: string,
  canteenId: string,
  canteenName: string,
  itemName: string,
) {
  const ids = await customerIds(collegeId);
  if (!ids.length) return;
  await db.insert(notifications).values(
    ids.map((userId) => ({
      userId,
      canteenId,
      kind: `MENU|${canteenId}`,
      title: "Today's menu updated",
      body: `${itemName} is now on the menu at ${canteenName}.`,
    })),
  );
}

const STATUS_NOTICE: Record<string, [string, string]> = {
  ACCEPTED: ['Order accepted', 'The kitchen has accepted your order.'],
  PREPARING: ['Your order is being prepared', 'The kitchen has started preparing your order.'],
  READY: ['Your order is ready for pickup', 'Please collect it with your token.'],
  COLLECTED: ['Order collected', 'Thank you. Your order has been handed over.'],
};

/**
 * Customer notice for a status change. Only the customer who placed the order receives it.
 * Staff accounts never receive customer notices. Repeated status calls create only one notice.
 */
export async function notifyOrderStatus(
  orderId: string,
  userId: string | null,
  orderNo: string,
  status: string,
) {
  const notice = STATUS_NOTICE[status];
  if (!userId || !notice) return;
  const kind = `ORDER|${orderId}|${status}`;
  const [existing] = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.kind, kind)))
    .limit(1);
  if (existing) return;
  await db.insert(notifications).values({
    userId,
    kind,
    title: notice[0],
    body: `${orderNo}: ${notice[1]}`,
  });
}

/** Kitchen staff of the canteen: a UPI order has come in. */
export async function notifyKitchenNewOrder(canteenId: string, orderId: string, orderNo: string, pendingPayment = false) {
  const kind = `KITCHEN_NEW|${orderId}`;
  const [existing] = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.canteenId, canteenId), eq(notifications.kind, kind)))
    .limit(1);
  if (existing) return;
  const ids = await staffIdsForCanteen(canteenId, 'KITCHEN');
  if (!ids.length) return;
  const body = pendingPayment
    ? `New UPI order ${orderNo} placed. Payment pending.`
    : `Order ${orderNo} paid via UPI. Ready to prepare.`;
  await db.insert(notifications).values(
    ids.map((userId) => ({
      userId,
      canteenId,
      kind,
      title: 'New UPI order',
      body,
    })),
  );
}

/** Food counter: the kitchen marked the order ready but payment is still pending. */
export async function notifyCounterVerifyPayment(canteenId: string, orderId: string, orderNo: string) {
  const kind = `VERIFY_PAY|${orderId}`;
  const [existing] = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.canteenId, canteenId), eq(notifications.kind, kind)))
    .limit(1);
  if (existing) return;
  await db.insert(notifications).values({
    canteenId,
    role: 'FOOD_COUNTER',
    kind,
    title: 'Verify payment for this order',
    body: `${orderNo} is ready but payment has not been recorded yet.`,
  });
}

/** Food counter: low or out-of-stock alert for the canteen. */
export async function notifyCounterLowStock(canteenId: string, itemName: string, qty: number, threshold: number) {
  const out = qty <= 0;
  const kind = `STOCK|${out ? 'OUT' : 'LOW'}|${itemName}`;
  const [existing] = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.canteenId, canteenId), eq(notifications.kind, kind)))
    .limit(1);
  if (existing) return;
  await db.insert(notifications).values({
    canteenId,
    role: 'FOOD_COUNTER',
    kind,
    title: out ? `Out of stock: ${itemName}` : `Low stock: ${itemName}`,
    body: out ? `${itemName} is out of stock.` : `${itemName} has ${qty} left (threshold ${threshold}).`,
  });
}

export { staffIdsForCanteen };