import { Router, type Request } from 'express';
import { z } from 'zod';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { bad, notFound } from '../lib/errors.js';
import { hasRole, requireRole } from '../middleware/auth.js';
import { notifyLowStock } from '../services/stock.js';
import { todayStr } from '../lib/util.js';
const {
  suppliers,
  canteens,
  ingredients,
  purchaseOrders,
  purchaseOrderItems,
  inventoryBatches,
  stockTransactions,
  dailyStockEntries,
} = schema;

export const purchasesRouter = Router();

purchasesRouter.use(requireRole('COLLEGE_ADMIN', 'SUPER_ADMIN'));

function collegeScope(req: Request): string {
  const user = req.user!;

  if (hasRole(user, 'SUPER_ADMIN')) {
    const collegeId = (req.query.collegeId ?? req.body?.collegeId) as string | undefined;
    if (!collegeId) throw bad('collegeId is required for super admin');
    return z.string().uuid().parse(collegeId);
  }

  if (!user.collegeId) throw bad('College ID not found');
  return user.collegeId;
}

const supplierBody = z.object({
  name: z.string().trim().min(2).max(120),
  phone: z.string().trim().regex(/^[6-9]\d{9}$/, 'Phone number must be exactly 10 digits').nullable().optional(),
  email: z.string().trim().email().max(150).nullable().optional(),
  collegeId: z.string().uuid().optional()
});

purchasesRouter.get('/suppliers', async (req, res) => {
  const collegeId = collegeScope(req);

  const result = await db
    .select()
    .from(suppliers)
    .where(eq(suppliers.collegeId, collegeId))
    .orderBy(asc(suppliers.name));

  res.json(result);
});

purchasesRouter.post('/suppliers', async (req, res) => {
  const collegeId = collegeScope(req);
  const body = supplierBody.parse(req.body);

  const [existing] = await db
    .select({ id: suppliers.id })
    .from(suppliers)
    .where(and(
      eq(suppliers.collegeId, collegeId),
      eq(suppliers.name, body.name)
    ));

  if (existing) {
    throw bad('Supplier already exists in this college', 'DUPLICATE');
  }
  if (body.phone) {
  const [existingPhone] = await db
    .select({ id: suppliers.id })
    .from(suppliers)
    .where(and(
      eq(suppliers.collegeId, collegeId),
      eq(suppliers.phone, body.phone)
    ));

  if (existingPhone) {
    throw bad('Phone number already exists for another supplier', 'DUPLICATE');
  }
}

  const [created] = await db
    .insert(suppliers)
    .values({
      collegeId,
      name: body.name,
      phone: body.phone ?? null,
      email: body.email ?? null
    })
    .returning();

  res.status(201).json(created);
});
const purchaseItemBody = z.object({
  ingredientId: z.string().uuid(),
  quantity: z.number().positive(),
  unitCost: z.number().nonnegative().nullable().optional(),
});

const createPurchaseBody = z.object({
  canteenId: z.string().uuid(),
  supplierId: z.string().uuid(),
  collegeId: z.string().uuid().optional(),
  items: z.array(purchaseItemBody).min(1),
});

purchasesRouter.post('/', async (req, res) => {
  const collegeId = collegeScope(req);
  const body = createPurchaseBody.parse(req.body);

  const [canteen] = await db.select().from(canteens)
    .where(and(
      eq(canteens.id, body.canteenId),
      eq(canteens.collegeId, collegeId)
    ));

  if (!canteen) throw notFound('Canteen not found in this college');

  const [supplier] = await db.select().from(suppliers)
    .where(and(
      eq(suppliers.id, body.supplierId),
      eq(suppliers.collegeId, collegeId)
    ));

  if (!supplier) throw notFound('Supplier not found in this college');

  const ingredientIds = [...new Set(body.items.map((item) => item.ingredientId))];

  if (ingredientIds.length !== body.items.length) {
    throw bad('Duplicate ingredients are not allowed', 'DUPLICATE');
  }

  const validIngredients = await db.select({ id: ingredients.id })
    .from(ingredients)
    .where(and(
      eq(ingredients.canteenId, body.canteenId),
      inArray(ingredients.id, ingredientIds)
    ));

  if (validIngredients.length !== ingredientIds.length) {
    throw bad('One or more ingredients do not belong to this canteen');
  }

  const created = await db.transaction(async (tx) => {
    const [purchase] = await tx.insert(purchaseOrders).values({
      canteenId: body.canteenId,
      supplierId: body.supplierId,
      status: 'DRAFT',
    }).returning();

    const items = await tx.insert(purchaseOrderItems).values(
      body.items.map((item) => ({
        purchaseOrderId: purchase.id,
        ingredientId: item.ingredientId,
        quantity: String(item.quantity),
        unitCost: item.unitCost == null ? null : String(item.unitCost),
      }))
    ).returning();

    return { ...purchase, items };
  });

  res.status(201).json(created);
});
purchasesRouter.get('/', async (req, res) => {
  const collegeId = collegeScope(req);

  const result = await db
    .select({
      purchase: purchaseOrders,
      supplierName: suppliers.name,
      canteenName: canteens.name,
    })
    .from(purchaseOrders)
    .innerJoin(canteens, eq(canteens.id, purchaseOrders.canteenId))
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .where(eq(canteens.collegeId, collegeId))
    .orderBy(desc(purchaseOrders.orderedOn));

  res.json(result);
});
purchasesRouter.get('/:id', async (req, res) => {
  const collegeId = collegeScope(req);
  const purchaseId = z.string().uuid().parse(req.params.id);

  const [purchase] = await db
    .select({
      purchase: purchaseOrders,
      supplierName: suppliers.name,
      canteenName: canteens.name,
    })
    .from(purchaseOrders)
    .innerJoin(canteens, eq(canteens.id, purchaseOrders.canteenId))
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .where(and(
      eq(purchaseOrders.id, purchaseId),
      eq(canteens.collegeId, collegeId)
    ));

  if (!purchase) throw notFound('Purchase order not found');

  const items = await db
    .select({
      item: purchaseOrderItems,
      ingredientName: ingredients.name,
      unit: ingredients.unit,
    })
    .from(purchaseOrderItems)
    .innerJoin(ingredients, eq(ingredients.id, purchaseOrderItems.ingredientId))
    .where(eq(purchaseOrderItems.purchaseOrderId, purchaseId));

  res.json({ ...purchase, items });
});
purchasesRouter.patch('/:id/order', async (req, res) => {
  const collegeId = collegeScope(req);
  const purchaseId = z.string().uuid().parse(req.params.id);

  const updated = await db.transaction(async (tx) => {
    const [purchase] = await tx
      .select()
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, purchaseId))
      .for('update');

    if (!purchase) throw notFound('Purchase order not found');

    const [canteen] = await tx
      .select()
      .from(canteens)
      .where(and(
        eq(canteens.id, purchase.canteenId),
        eq(canteens.collegeId, collegeId)
      ));

    if (!canteen) throw notFound('Purchase order not found');

    if (purchase.status !== 'DRAFT') {
      throw bad('Only DRAFT purchases can be ordered', 'INVALID_STATUS');
    }

    const [result] = await tx
      .update(purchaseOrders)
      .set({ status: 'ORDERED' })
      .where(eq(purchaseOrders.id, purchaseId))
      .returning();

    return result;
  });

  res.json(updated);
});

const receivePurchaseBody = z.object({
  items: z.array(z.object({
    purchaseOrderItemId: z.string().uuid(),
    expiresOn: z.string().datetime().nullable().optional(),
  })).optional().default([]),
});

purchasesRouter.patch('/:id/receive', async (req, res) => {
  const collegeId = collegeScope(req);
  const purchaseId = z.string().uuid().parse(req.params.id);
  const body = receivePurchaseBody.parse(req.body);

  const received = await db.transaction(async (tx) => {
    const [purchase] = await tx
      .select()
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, purchaseId))
      .for('update');

    if (!purchase) throw notFound('Purchase order not found');

    const [canteen] = await tx
      .select()
      .from(canteens)
      .where(and(
        eq(canteens.id, purchase.canteenId),
        eq(canteens.collegeId, collegeId)
      ));

    if (!canteen) throw notFound('Purchase order not found');

    if (purchase.status !== 'ORDERED') {
      throw bad('Only ORDERED purchases can be received', 'INVALID_STATUS');
    }

    const items = await tx
      .select()
      .from(purchaseOrderItems)
      .where(eq(purchaseOrderItems.purchaseOrderId, purchaseId));

    if (items.length === 0) {
      throw bad('Purchase order has no items');
    }

    const expiryMap = new Map(
      body.items.map((item) => [item.purchaseOrderItemId, item.expiresOn])
    );

    if (expiryMap.size !== body.items.length) {
      throw bad('Duplicate purchase item expiry entries', 'DUPLICATE');
    }

    const itemIds = new Set(items.map((item) => item.id));

    for (const id of expiryMap.keys()) {
      if (!itemIds.has(id)) {
        throw bad('Invalid purchase order item');
      }
    }

    const results = [];

    for (const item of items) {
      const [ingredient] = await tx
        .select()
        .from(ingredients)
        .where(and(
          eq(ingredients.id, item.ingredientId),
          eq(ingredients.canteenId, purchase.canteenId)
        ))
        .for('update');

      if (!ingredient) {
        throw bad('Ingredient not found in this canteen');
      }

      const opening = Number(ingredient.currentQty);
      const quantity = Number(item.quantity);
      const threshold = Number(ingredient.minThreshold);
      const closing = Math.round((opening + quantity) * 1000) / 1000;

      await tx.update(ingredients)
        .set({ currentQty: String(closing) })
        .where(eq(ingredients.id, ingredient.id));

      await tx.insert(inventoryBatches).values({
        ingredientId: ingredient.id,
        quantity: String(quantity),
        costPerUnit: item.unitCost,
        expiresOn: expiryMap.get(item.id)
          ? new Date(expiryMap.get(item.id)!)
          : null,
      });

      await tx.insert(stockTransactions).values({
        canteenId: purchase.canteenId,
        ingredientId: ingredient.id,
        type: 'RECEIVED',
        quantity: String(quantity),
        balanceAfter: String(closing),
        referenceId: purchase.id,
        userId: req.user!.id,
      });

      await tx.insert(dailyStockEntries).values({
        canteenId: purchase.canteenId,
        ingredientId: ingredient.id,
        stockDate: todayStr(),
        openingStock: String(opening),
        received: String(quantity),
        used: '0',
        wastage: '0',
        closingStock: String(closing),
        minThreshold: String(threshold),
        remarks: `Purchase received: ${purchase.id}`,
        enteredById: req.user!.id,
      });

      if (closing <= threshold) {
        await notifyLowStock(
          tx,
          purchase.canteenId,
          ingredient.name,
          closing,
          threshold
        );
      }

      results.push({
        ingredientId: ingredient.id,
        ingredientName: ingredient.name,
        received: quantity,
        closingStock: closing,
      });
    }

    const [updated] = await tx
      .update(purchaseOrders)
      .set({ status: 'RECEIVED' })
      .where(eq(purchaseOrders.id, purchaseId))
      .returning();

    return { purchase: updated, receivedItems: results };
  });

  res.json(received);
});
