import { and, eq, sql, asc, inArray, gt, gte, isNull, or } from 'drizzle-orm';
import { schema, type Tx } from '../db/index.js';
import { bad, notFound } from '../lib/errors.js';

const {
  foodItems,
  ingredients,
  recipes,
  dailyStockEntries,
  stockTransactions,
  notifications,
  orders,
  orderItems,
  orderStockReservations,
  orderStockReservationItems,
  inventoryBatches,
  orderStockReservationBatches,
} = schema;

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
export interface OrderStockCheckInput {
  canteenId: string;
  items: { foodItemId: string; quantity: number }[];
}

export async function checkOrderStockAvailability(
  tx: Tx,
  p: OrderStockCheckInput,
) {
  const merged = new Map<string, number>();

  for (const item of p.items) {
    if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 20) {
      throw bad('Quantity must be 1-20');
    }

    merged.set(
      item.foodItemId,
      (merged.get(item.foodItemId) ?? 0) + item.quantity,
    );
  }

  if (!merged.size) throw bad('Cart is empty');

  const foodShortages: {
    foodItemId: string;
    name: string;
    required: number;
    available: number;
    reason?: string;
  }[] = [];

  const ingredientNeeds = new Map<
    string,
    { name: string; required: number; available: number }
  >();

  for (const [foodItemId, quantity] of merged) {
    const [food] = await tx
      .select()
      .from(foodItems)
      .where(
        and(
          eq(foodItems.id, foodItemId),
          eq(foodItems.canteenId, p.canteenId),
        ),
      );

    if (!food || !food.isPublished || food.isSoldOut) {
      foodShortages.push({
        foodItemId,
        name: food?.name ?? 'Unknown item',
        required: quantity,
        available: food?.availableQty ?? 0,
        reason: 'ITEM_UNAVAILABLE',
      });
      continue;
    }

    if (food.availableQty < quantity) {
      foodShortages.push({
        foodItemId,
        name: food.name,
        required: quantity,
        available: food.availableQty,
        reason: 'INSUFFICIENT_STOCK',
      });
    }

    const recipeRows = await tx
      .select({
        ingredientId: ingredients.id,
        ingredientName: ingredients.name,
        canteenId: ingredients.canteenId,
        qtyPerServing: recipes.qtyPerServing,
        currentQty: ingredients.currentQty,
      })
      .from(recipes)
      .innerJoin(ingredients, eq(recipes.ingredientId, ingredients.id))
      .where(eq(recipes.foodItemId, foodItemId));

    for (const recipe of recipeRows) {
  if (recipe.canteenId !== p.canteenId) {
    throw bad(
      `Invalid recipe: ingredient "${recipe.ingredientName}" belongs to another canteen`,
    );
  }

  const required =
    Math.round(Number(recipe.qtyPerServing) * quantity * 1000) / 1000;

  const existing = ingredientNeeds.get(recipe.ingredientId);

  if (existing) {
    existing.required =
      Math.round((existing.required + required) * 1000) / 1000;
  } else {
    ingredientNeeds.set(recipe.ingredientId, {
      name: recipe.ingredientName,
      required,
      available: Number(recipe.currentQty),
    });
  }
}
  }

  const ingredientShortages = [...ingredientNeeds.entries()]
    .filter(([, item]) => item.required > item.available)
    .map(([ingredientId, item]) => ({
      ingredientId,
      name: item.name,
      required: item.required,
      available: item.available,
      missing:
        Math.round((item.required - item.available) * 1000) / 1000,
    }));

  return {
    available:
      foodShortages.length === 0 && ingredientShortages.length === 0,
    foodShortages,
    ingredientShortages,
  };
}

export async function reserveOrderStock(tx: Tx, orderId: string) {
  // Lock the order so duplicate reservation calls cannot run together.
  const [order] = await tx
    .select()
    .from(orders)
    .where(eq(orders.id, orderId))
    .for('update');

  if (!order) throw notFound('Order not found');

  // Idempotency: never reserve the same order twice.
  const [existing] = await tx
    .select()
    .from(orderStockReservations)
    .where(eq(orderStockReservations.orderId, orderId));

  if (existing) return existing;

  const lines = await tx
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId));

  if (!lines.length) throw bad('Order has no items');

  const foodItemIds = [...new Set(lines.map((line) => line.foodItemId))];

  const recipeRows = await tx
    .select({
      ingredientId: ingredients.id,
      ingredientName: ingredients.name,
      ingredientCanteenId: ingredients.canteenId,
      qtyPerServing: recipes.qtyPerServing,
      foodItemId: recipes.foodItemId,
    })
    .from(recipes)
    .innerJoin(ingredients, eq(recipes.ingredientId, ingredients.id))
    .where(inArray(recipes.foodItemId, foodItemIds));

  const needs = new Map<string, number>();

  for (const recipe of recipeRows) {
    if (recipe.ingredientCanteenId !== order.canteenId) {
      throw bad(`Invalid recipe ingredient: ${recipe.ingredientName}`);
    }

    const line = lines.find((item) => item.foodItemId === recipe.foodItemId);
    if (!line) continue;

    const required =
      Math.round(Number(recipe.qtyPerServing) * line.quantity * 1000) / 1000;

    needs.set(
      recipe.ingredientId,
      Math.round(((needs.get(recipe.ingredientId) ?? 0) + required) * 1000) / 1000,
    );
  }

  const ingredientIds = [...needs.keys()].sort();

  // Lock ingredient rows in a stable order to prevent deadlocks.
  const lockedIngredients = ingredientIds.length
    ? await tx
        .select()
        .from(ingredients)
        .where(
          and(
            eq(ingredients.canteenId, order.canteenId),
            inArray(ingredients.id, ingredientIds),
          ),
        )
        .orderBy(asc(ingredients.id))
        .for('update')
    : [];

  if (lockedIngredients.length !== ingredientIds.length) {
    throw bad('One or more recipe ingredients are unavailable');
  }

  for (const ingredient of lockedIngredients) {
    const required = needs.get(ingredient.id)!;

    if (Number(ingredient.currentQty) < required) {
      throw bad(
        `Insufficient ingredient stock: ${ingredient.name}`,
        'INSUFFICIENT_STOCK',
      );
    }
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 5 * 60 * 1000);

  const [reservation] = await tx
    .insert(orderStockReservations)
    .values({
      orderId,
      canteenId: order.canteenId,
      status: 'ACTIVE',
      expiresAt,
    })
    .returning();

  // Store food quantities already deducted by placeOrder().
  const reservationItems = [
    ...lines.map((line) => ({
      reservationId: reservation.id,
      foodItemId: line.foodItemId,
      quantity: String(line.quantity),
    })),
    ...lockedIngredients.map((ingredient) => ({
      reservationId: reservation.id,
      ingredientId: ingredient.id,
      quantity: String(needs.get(ingredient.id)!),
    })),
  ];

  const insertedReservationItems = await tx.insert(orderStockReservationItems).values(reservationItems).returning();

  // Deduct ingredient stock atomically.
  for (const ingredient of lockedIngredients) {
    const required = needs.get(ingredient.id)!;

    // Find the reservation item for this ingredient.
    const reservationItem = insertedReservationItems.find(
      (item) => item.ingredientId === ingredient.id,
    );

    if (!reservationItem) {
      throw bad(`Reservation item missing for ingredient: ${ingredient.name}`);
    }

    // Lock eligible batches in FIFO order. Expired batches are excluded.
    const batchNow = new Date();
    const batches = await tx
      .select()
      .from(inventoryBatches)
      .where(
        and(
          eq(inventoryBatches.ingredientId, ingredient.id),
          gt(inventoryBatches.quantity, '0'),
          or(
            isNull(inventoryBatches.expiresOn),
            gte(inventoryBatches.expiresOn, batchNow),
          ),
        ),
      )
      .orderBy(asc(inventoryBatches.receivedOn), asc(inventoryBatches.id))
      .for('update');

    let remaining = required;

    for (const batch of batches) {
      if (remaining <= 0) break;

      const available = Number(batch.quantity);
      const allocated = Math.min(available, remaining);
      const batchAfter =
        Math.round((available - allocated) * 1000) / 1000;

      await tx
        .update(inventoryBatches)
        .set({ quantity: String(batchAfter) })
        .where(eq(inventoryBatches.id, batch.id));

      await tx.insert(orderStockReservationBatches).values({
        reservationItemId: reservationItem.id,
        inventoryBatchId: batch.id,
        quantity: String(allocated),
      });

      remaining =
        Math.round((remaining - allocated) * 1000) / 1000;
    }

    if (remaining > 0) {
      throw bad(
        `Insufficient non-expired batch stock: ${ingredient.name}`,
        'INSUFFICIENT_BATCH_STOCK',
      );
    }

    const after =
      Math.round((Number(ingredient.currentQty) - required) * 1000) / 1000;

    await tx
      .update(ingredients)
      .set({ currentQty: String(after) })
      .where(eq(ingredients.id, ingredient.id));

    await tx.insert(stockTransactions).values({
      canteenId: order.canteenId,
      ingredientId: ingredient.id,
      type: 'RESERVED',
      quantity: String(required),
      balanceAfter: String(after),
      referenceId: orderId,
      userId: order.userId ?? order.createdByStaffId ?? null,
    });

    if (after <= Number(ingredient.minThreshold)) {
      await notifyLowStock(
        tx,
        order.canteenId,
        ingredient.name,
        after,
        Number(ingredient.minThreshold),
      );
    }
  }

  return reservation;
}

export async function commitOrderStock(tx: Tx, orderId: string) {
  const [reservation] = await tx
    .select()
    .from(orderStockReservations)
    .where(eq(orderStockReservations.orderId, orderId))
    .for('update');

  if (!reservation) throw notFound('Stock reservation not found');

  if (reservation.status === 'COMMITTED') return reservation;

  if (reservation.status !== 'ACTIVE') {
  throw bad('Stock reservation is no longer active', 'RESERVATION_NOT_ACTIVE');
}


  if (reservation.expiresAt.getTime() <= Date.now()) {
    throw bad('Stock reservation has expired', 'RESERVATION_EXPIRED');
  }

  const items = await tx
    .select()
    .from(orderStockReservationItems)
    .where(eq(orderStockReservationItems.reservationId, reservation.id));

  const ingredientItems = items.filter((item) => item.ingredientId !== null);

  for (const item of ingredientItems) {
    const [ingredient] = await tx
      .select()
      .from(ingredients)
      .where(eq(ingredients.id, item.ingredientId!));

    if (!ingredient) throw notFound('Reserved ingredient not found');

    await tx.insert(stockTransactions).values({
      canteenId: reservation.canteenId,
      ingredientId: ingredient.id,
      type: 'USED',
      quantity: item.quantity,
      balanceAfter: ingredient.currentQty,
      referenceId: orderId,
    });
  }

  const [updated] = await tx
    .update(orderStockReservations)
    .set({
      status: 'COMMITTED',
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(orderStockReservations.id, reservation.id),
        eq(orderStockReservations.status, 'ACTIVE'),
      ),
    )
    .returning();

  if (!updated) {
    throw bad('Reservation could not be committed', 'RESERVATION_NOT_ACTIVE');
  }

  return updated;
}

export async function releaseOrderStock(tx: Tx, orderId: string) {
  const [reservation] = await tx
    .select()
    .from(orderStockReservations)
    .where(eq(orderStockReservations.orderId, orderId))
    .for('update');

  if (!reservation) throw notFound('Stock reservation not found');

  if (reservation.status === 'RELEASED') return reservation;

  if (!['ACTIVE', 'COMMITTED'].includes(reservation.status)) {
  throw bad('Only active or committed reservations can be released', 'RESERVATION_NOT_ACTIVE');
}

  const items = await tx
    .select()
    .from(orderStockReservationItems)
    .where(eq(orderStockReservationItems.reservationId, reservation.id));

  // Restore food item quantities already deducted during order placement.
  const foodItemsToRestore = items
    .filter((item) => item.foodItemId !== null)
    .sort((a, b) => a.foodItemId!.localeCompare(b.foodItemId!));

  for (const item of foodItemsToRestore) {
    const [food] = await tx
      .select()
      .from(foodItems)
    .where(
  and(
    eq(foodItems.id, item.foodItemId!),
    eq(foodItems.canteenId, reservation.canteenId),
  ),
)
      .for('update');

    if (!food) throw notFound('Reserved food item not found');

    const quantity = Number(item.quantity);
    const after = food.availableQty + quantity;

    await tx
      .update(foodItems)
      .set({ availableQty: after })
      .where(eq(foodItems.id, food.id));

    await tx.insert(stockTransactions).values({
      canteenId: reservation.canteenId,
      foodItemId: food.id,
      type: 'RELEASED',
      quantity: String(quantity),
      balanceAfter: String(after),
      referenceId: orderId,
    });
  }

  // Restore reserved ingredient quantities.
  const ingredientItems = items
    .filter((item) => item.ingredientId !== null)
    .sort((a, b) => a.ingredientId!.localeCompare(b.ingredientId!));

  for (const item of ingredientItems) {
    const [ingredient] = await tx
      .select()
      .from(ingredients)
      .where(
        and(
          eq(ingredients.id, item.ingredientId!),
          eq(ingredients.canteenId, reservation.canteenId),
        ),
      )
      .for('update');

    if (!ingredient) throw notFound('Reserved ingredient not found');

    const quantity = Number(item.quantity);

    // Restore the exact FIFO batches reserved for this item.
    const batchAllocations = await tx
      .select()
      .from(orderStockReservationBatches)
      .where(
        eq(orderStockReservationBatches.reservationItemId, item.id),
      )
      .orderBy(asc(orderStockReservationBatches.inventoryBatchId));

    let restoredBatchQuantity = 0;

    for (const allocation of batchAllocations) {
      const [batch] = await tx
        .select()
        .from(inventoryBatches)
        .where(
          and(
            eq(inventoryBatches.id, allocation.inventoryBatchId),
            eq(inventoryBatches.ingredientId, ingredient.id),
          ),
        )
        .for('update');

      if (!batch) {
        throw notFound('Reserved inventory batch not found');
      }

      const batchAfter =
        Math.round(
          (Number(batch.quantity) + Number(allocation.quantity)) * 1000,
        ) / 1000;

      await tx
        .update(inventoryBatches)
        .set({ quantity: String(batchAfter) })
        .where(eq(inventoryBatches.id, batch.id));

      restoredBatchQuantity =
        Math.round(
          (restoredBatchQuantity + Number(allocation.quantity)) * 1000,
        ) / 1000;
    }

    if (
      batchAllocations.length > 0 &&
      restoredBatchQuantity !== quantity
    ) {
      throw bad(
        'Batch restoration quantity mismatch',
        'BATCH_RESTORATION_MISMATCH',
      );
    }

    const after =
      Math.round((Number(ingredient.currentQty) + quantity) * 1000) / 1000;

    await tx
      .update(ingredients)
      .set({ currentQty: String(after) })
      .where(eq(ingredients.id, ingredient.id));

    await tx.insert(stockTransactions).values({
      canteenId: reservation.canteenId,
      ingredientId: ingredient.id,
      type: 'RELEASED',
      quantity: String(quantity),
      balanceAfter: String(after),
      referenceId: orderId,
    });
  }

  const [updated] = await tx
    .update(orderStockReservations)
    .set({
      status: 'RELEASED',
      updatedAt: new Date(),
    })
    .where(
  and(
    eq(orderStockReservations.id, reservation.id),
    eq(orderStockReservations.status, reservation.status),
  ),
)
    .returning();

  if (!updated) {
    throw bad('Reservation could not be released', 'RESERVATION_NOT_ACTIVE');
  }

  return updated;
}
