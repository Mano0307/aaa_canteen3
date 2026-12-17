import { and, eq } from 'drizzle-orm';
import { db, schema, type Tx } from '../db/index.js';

const { collectionTokens, orders, payments, collectionLogs } = schema;
type Result = (typeof schema.collectionResult.enumValues)[number];

export const normaliseToken = (raw: string) => raw.trim().toUpperCase().replace(/^AAAC:/, '');

async function evaluate(tx: Tx, canteenId: string, code: string, lock: boolean) {
  const q = tx.select({ t: collectionTokens, o: orders }).from(collectionTokens)
    .innerJoin(orders, eq(orders.id, collectionTokens.orderId)).where(eq(collectionTokens.tokenCode, code));
  const [row] = lock ? await q.for('update', { of: collectionTokens }) : await q;
  if (!row) return { result: 'INVALID_TOKEN' as Result };
  const { t, o } = row;
  if (t.canteenId !== canteenId) return { result: 'WRONG_CANTEEN' as Result }; // reveals nothing about the order
  if (t.status === 'COLLECTED' || o.status === 'COLLECTED') return { result: 'ALREADY_COLLECTED' as Result, order: o, token: t };
  if (t.status !== 'ACTIVE' || o.status === 'CANCELLED') return { result: 'INVALID_TOKEN' as Result, order: o, token: t };
  if (o.status !== 'READY') return { result: 'NOT_READY' as Result, order: o, token: t };
  const [pay] = await tx.select().from(payments).where(eq(payments.orderId, o.id));
  if (!pay || pay.status !== 'PAID') return { result: 'PAYMENT_PENDING' as Result, order: o, token: t };
  return { result: 'SUCCESS' as Result, order: o, token: t };
}

export async function logAttempt(staffId: string | null, canteenId: string | null, input: string, result: Result, orderId?: string) {
  await db.insert(collectionLogs).values({ staffId, canteenId, tokenInput: input.slice(0, 40), result, orderId });
}

/** Read-only check; never consumes the token. */
export async function verifyToken(staffId: string, canteenId: string, raw: string) {
  const code = normaliseToken(raw);
  const r = await db.transaction((tx) => evaluate(tx, canteenId, code, false));
  if (r.result !== 'SUCCESS') await logAttempt(staffId, canteenId, code, r.result, r.order?.id);
  return r;
}

/**
 * One-time collection. The token row is locked FOR UPDATE, re-validated, then flipped with
 * `UPDATE ... WHERE status='ACTIVE'`; a concurrent second attempt sees COLLECTED and is rejected.
 */
export async function confirmCollection(staffId: string, canteenId: string, raw: string) {
  const code = normaliseToken(raw);
  const r = await db.transaction(async (tx) => {
    const ev = await evaluate(tx, canteenId, code, true);
    if (ev.result !== 'SUCCESS') return ev;
    const now = new Date();
    const upd = await tx.update(collectionTokens).set({ status: 'COLLECTED', collectedById: staffId, collectedAt: now })
      .where(and(eq(collectionTokens.id, ev.token!.id), eq(collectionTokens.status, 'ACTIVE'))).returning();
    if (!upd.length) return { result: 'ALREADY_COLLECTED' as Result, order: ev.order, token: ev.token };
    const [o] = await tx.update(orders).set({ status: 'COLLECTED', collectedAt: now }).where(eq(orders.id, ev.order!.id)).returning();
    return { ...ev, order: o };
  });
  await logAttempt(staffId, canteenId, code, r.result, r.order?.id);
  return r;
}
