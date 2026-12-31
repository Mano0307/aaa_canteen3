import { and, eq, lte } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { releaseOrderStock } from './stock.js';

const { orderStockReservations } = schema;

let isRunning = false;

export async function releaseExpiredOrderReservations() {
  if (isRunning) return;

  isRunning = true;

  try {
    const expiredReservations = await db
      .select({ orderId: orderStockReservations.orderId })
      .from(orderStockReservations)
      .where(
        and(
          eq(orderStockReservations.status, 'ACTIVE'),
          lte(orderStockReservations.expiresAt, new Date()),
        ),
      )
      .limit(100);

    for (const reservation of expiredReservations) {
      try {
        await db.transaction(async (tx) => {
          await releaseOrderStock(tx, reservation.orderId);
        });
        console.log(`Expired stock reservation released: ${reservation.orderId}`);
      } catch (error) {
        console.error(
          `Failed to release reservation ${reservation.orderId}:`,
          error,
        );
      }
    }
  } finally {
    isRunning = false;
  }
}

export function startReservationExpiryWorker() {
  void releaseExpiredOrderReservations();

  return setInterval(() => {
    void releaseExpiredOrderReservations();
  }, 30_000);
}
