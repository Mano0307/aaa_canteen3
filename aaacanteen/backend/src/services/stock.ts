import { and, eq, sql } from 'drizzle-orm';
import { schema, type Tx } from '../db/index.js';
import { bad, notFound } from '../lib/errors.js';

const { foodItems, ingredients, dailyStockEntries, stockTransactions, notifications } = schema;

export async function notifyLowStock(tx: Tx, canteenId: string, name: string, qty: number, threshold: number) {
  const out = qty <= 0;
  await tx.insert(notifications).values({
    canteenId, kind: out ? 'OUT_OF_STOCK' : 'LOW_STOCK',
    title: out ? `Out of stock: ${name}` : `Low stock: ${name}`,
    body: out ? `${name} is out of stock.` : `${name} has ${qty} left (threshold ${threshold}).`,
  });
}

export interface StockEntryInput {
  canteenId: string; foodItemId?: string; ingredientId?: string; stockDate: string;
  received: number; used: number; wastage: number; minThreshold?: number; remarks?: string; userId: string;
}

/**
 * Appends a daily stock entry. Opening stock is always the live value read under a row lock, so
 * history is never overwritten and concurrent orders cannot be lost.
 * Closing = Opening + Received - Used - Wastage.
 */
export async function recordStockEntry(tx: Tx, p: StockEntryInput) {
  if (!!p.foodItemId === !!p.ingredientId) throw bad('Provide exactly one of foodItemId or ingredientId');
  for (const [k, v] of Object.entries({ received: p.received, used: p.used, wastage: p.wastage, minThreshold: p.minThreshold ?? 0 }))
    if (!Number.isFinite(v) || v < 0) throw bad(`${k} cannot be negative`, 'NEGATIVE_STOCK');

  let opening: number; let name: string; let threshold: number;
  if (p.foodItemId) {
    const [f] = await tx.select().from(foodItems).where(and(eq(foodItems.id, p.foodItemId), eq(foodItems.canteenId, p.canteenId))).for('update');
    if (!f) throw notFound('Food item not found in this canteen');
    if (![p.received, p.used, p.wastage].every(Number.isInteger)) throw bad('Food quantities must be whole numbers');
    opening = f.availableQty; name = f.name; threshold = p.minThreshold ?? f.lowStockThreshold;
  } else {
    const [i] = await tx.select().from(ingredients).where(and(eq(ingredients.id, p.ingredientId!), eq(ingredients.canteenId, p.canteenId))).for('update');
    if (!i) throw notFound('Ingredient not found in this canteen');
    opening = Number(i.currentQty); name = i.name; threshold = p.minThreshold ?? Number(i.minThreshold);
  }
  const available = opening + p.received;
  if (p.used > available) throw bad('Used quantity exceeds available quantity', 'USED_EXCEEDS_AVAILABLE');
  if (p.wastage > available) throw bad('Wastage exceeds available quantity', 'WASTAGE_EXCEEDS_AVAILABLE');
  const closing = Math.round((available - p.used - p.wastage) * 1000) / 1000;
  if (closing < 0) throw bad('Used + wastage exceeds available quantity', 'NEGATIVE_CLOSING');

  if (p.foodItemId) await tx.update(foodItems).set({ availableQty: closing, lowStockThreshold: threshold }).where(eq(foodItems.id, p.foodItemId));
  else await tx.update(ingredients).set({ currentQty: String(closing), minThreshold: String(threshold) }).where(eq(ingredients.id, p.ingredientId!));

  const [entry] = await tx.insert(dailyStockEntries).values({
    canteenId: p.canteenId, foodItemId: p.foodItemId, ingredientId: p.ingredientId, stockDate: p.stockDate,
    openingStock: String(opening), received: String(p.received), used: String(p.used), wastage: String(p.wastage),
    closingStock: String(closing), minThreshold: String(threshold), remarks: p.remarks, enteredById: p.userId,
  }).returning();

  let running = opening;
  const txs: [typeof schema.stockTxType.enumValues[number], number][] = [['OPENING', opening], ['RECEIVED', p.received], ['USED', p.used], ['WASTAGE', p.wastage]];
  for (const [type, q] of txs) {
    if (type !== 'OPENING' && q === 0) continue;
    if (type === 'RECEIVED') running += q; else if (type === 'USED' || type === 'WASTAGE') running -= q;
    await tx.insert(stockTransactions).values({
      canteenId: p.canteenId, foodItemId: p.foodItemId, ingredientId: p.ingredientId, type,
      quantity: String(q), balanceAfter: String(running), referenceId: entry.id, userId: p.userId,
    });
  }
  if (closing <= threshold) await notifyLowStock(tx, p.canteenId, name, closing, threshold);
  return entry;
}
