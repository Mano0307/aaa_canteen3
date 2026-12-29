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

/** Every customer of the college gets a "Today's menu updated" notice when an item is newly published. */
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

/** Tells the customer who placed the order about each status change. Orders without an account are skipped. */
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