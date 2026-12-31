import { Router } from 'express';
import { z } from 'zod';
import multer from 'multer';
import path from 'node:path';
import crypto from 'node:crypto';
import { and, asc, desc, eq, gte, lte, sql, or, isNull } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { bad, forbidden, notFound } from '../lib/errors.js';
import { canteenAccess, hasRole, requireAuth } from '../middleware/auth.js';
import { recordStockEntry } from '../services/stock.js';
import {
  buildEffectiveDailyHours,
  CANTEEN_TZ,
  isValidDateStr,
  localDateInTz,
  resolveEffectiveDailyHours,
  TIME_RE,
} from '../services/hours.js';
import { todayStr } from '../lib/util.js';
import { audit } from '../lib/audit.js';
import { emitToCanteen } from '../realtime.js';

const { canteens, canteenDailyHours, foodItems, foodCategories, dailyMenus, dailyMenuItems, dailyStockEntries, stockTransactions, ingredients, notifications, users } = schema;
export const staffRouter = Router();
staffRouter.use(requireAuth);

const EXT: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const upload = multer({
  storage: multer.diskStorage({ destination: path.resolve('uploads'), filename: (_r, f, cb) => cb(null, crypto.randomUUID() + EXT[f.mimetype]) }),
  limits: { fileSize: 5 * 1024 * 1024 }, fileFilter: (_r, f, cb) => cb(EXT[f.mimetype] ? null : (bad('Only JPG, PNG or WebP images') as any), !!EXT[f.mimetype]),
});

staffRouter.post('/canteens/:id/uploads', async (req, res, next) => { try { await canteenAccess(req.user!, req.params.id, 'canManageMenu'); next(); } catch (e) { next(e); } },
  upload.single('image'), (req, res) => { if (!req.file) throw bad('No image uploaded'); res.status(201).json({ url: `/uploads/${req.file.filename}` }); });

// ───── menu ─────
const foodBody = z.object({
  name: z.string().trim().min(2).max(80), description: z.string().max(300).optional(), categoryId: z.string().uuid().nullable().optional(),
  price: z.number().positive().max(10000), imageUrl: z.string().max(300).nullable().optional(), isVeg: z.boolean().default(true),
  initialQty: z.number().int().min(0).max(100000).default(0), lowStockThreshold: z.number().int().min(0).default(5),
});

async function checkCategory(collegeId: string, categoryId?: string | null) {
  if (!categoryId) return;
  const [c] = await db.select().from(foodCategories).where(and(eq(foodCategories.id, categoryId), eq(foodCategories.collegeId, collegeId)));
  if (!c) throw bad('Category does not belong to this college');
}

staffRouter.get('/canteens/:id/food', async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, ['canManageMenu', 'canManageStock', 'canBill']);
  const today = todayStr();
  const rows = await db.select({
    f: foodItems,
    inTodayMenu: sql<boolean>`exists (
      select 1 from daily_menu_items d
      join daily_menus m on m.id = d.daily_menu_id
      where d.food_item_id = food_items.id
        and m.canteen_id = ${c.id}
        and m.menu_date = ${today}
        and m.is_published = true
    )`,
  }).from(foodItems).where(eq(foodItems.canteenId, c.id)).orderBy(asc(foodItems.name));
  res.json(rows.map(({ f, inTodayMenu }) => {
    const onTodayMenu = Boolean(inTodayMenu);
    return {
      ...f,
      isPublished: f.isPublished && onTodayMenu,
      itemPublished: f.isPublished,
      inTodayMenu: onTodayMenu,
    };
  }));
});

staffRouter.post('/canteens/:id/food', async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, 'canManageMenu');
  const b = foodBody.parse(req.body); await checkCategory(c.collegeId, b.categoryId);
  const item = await db.transaction(async (tx) => {
    const [f] = await tx.insert(foodItems).values({ canteenId: c.id, name: b.name, description: b.description, categoryId: b.categoryId, price: b.price.toFixed(2),
      imageUrl: b.imageUrl, isVeg: b.isVeg, lowStockThreshold: b.lowStockThreshold }).returning();
    if (b.initialQty > 0) await recordStockEntry(tx, { canteenId: c.id, foodItemId: f.id, stockDate: todayStr(), received: b.initialQty, used: 0, wastage: 0, remarks: 'Initial quantity', userId: req.user!.id });
    return f;
  }).catch((e) => { if (e?.cause?.code === '23505') throw bad('A food item with this name already exists in this canteen', 'DUPLICATE'); throw e; });
  res.status(201).json((await db.select().from(foodItems).where(eq(foodItems.id, item.id)))[0]);
});

async function ownItem(req: any, needs: any) {
  const [f] = await db.select().from(foodItems).where(eq(foodItems.id, req.params.id));
  if (!f) throw notFound('Food item not found');
  const c = await canteenAccess(req.user!, f.canteenId, needs); // item's own canteen, not a client-supplied one
  return { f, c };
}

staffRouter.put('/food/:id', async (req, res) => {
  const { f, c } = await ownItem(req, 'canManageMenu');
  const b = foodBody.omit({ initialQty: true }).partial().parse(req.body); await checkCategory(c.collegeId, b.categoryId);
  const { price, ...rest } = b;
  const [u] = await db.update(foodItems).set({ ...rest, ...(price !== undefined ? { price: price.toFixed(2) } : {}) }).where(eq(foodItems.id, f.id)).returning();
  await audit(req.user!.id, c.collegeId, 'FOOD_UPDATED', 'food_item', f.id, b);
  res.json(u);
});

staffRouter.post('/food/:id/publish', async (req, res) => {
  const { f, c } = await ownItem(req, 'canManageMenu');
  const b = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), quantity: z.number().int().min(0).optional() }).parse(req.body ?? {});
  const date = b.date ?? todayStr();
  await db.transaction(async (tx) => {
    await tx.update(foodItems).set({ isPublished: true, isSoldOut: false }).where(eq(foodItems.id, f.id));
    await tx.insert(dailyMenus).values({ canteenId: c.id, menuDate: date, isPublished: true, publishedAt: new Date() }).onConflictDoUpdate({ target: [dailyMenus.canteenId, dailyMenus.menuDate], set: { isPublished: true, publishedAt: new Date() } });
    const [m] = await tx.select().from(dailyMenus).where(and(eq(dailyMenus.canteenId, c.id), eq(dailyMenus.menuDate, date)));
    await tx.insert(dailyMenuItems).values({ dailyMenuId: m.id, foodItemId: f.id, quantity: b.quantity ?? f.availableQty }).onConflictDoUpdate({ target: [dailyMenuItems.dailyMenuId, dailyMenuItems.foodItemId], set: { quantity: b.quantity ?? f.availableQty } });
  });
  res.json((await db.select().from(foodItems).where(eq(foodItems.id, f.id)))[0]);
});
staffRouter.post('/food/:id/unpublish', async (req, res) => {
  const { f } = await ownItem(req, 'canManageMenu');
  const today = todayStr();
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(foodItems).set({ isPublished: false }).where(eq(foodItems.id, f.id)).returning();
    const [menu] = await tx.select({ id: dailyMenus.id }).from(dailyMenus)
      .where(and(eq(dailyMenus.canteenId, f.canteenId), eq(dailyMenus.menuDate, today)));
    if (menu) {
      await tx.delete(dailyMenuItems)
        .where(and(eq(dailyMenuItems.dailyMenuId, menu.id), eq(dailyMenuItems.foodItemId, f.id)));
    }
    return row;
  });
  res.json({ ...updated, itemPublished: updated.isPublished, inTodayMenu: false });
});
staffRouter.post('/food/:id/sold-out', async (req, res) => {
  const { f } = await ownItem(req, ['canManageMenu', 'canManageStock']);
  const { soldOut } = z.object({ soldOut: z.boolean() }).parse(req.body);
  const updated = (await db.update(foodItems).set({ isSoldOut: soldOut }).where(eq(foodItems.id, f.id)).returning())[0];
  emitToCanteen(f.canteenId, 'stock:update', { canteenId: f.canteenId });
  res.json(updated);
});

staffRouter.post('/canteens/:id/categories', async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, 'canManageMenu');
  const b = z.object({ name: z.string().trim().min(2).max(40) }).parse(req.body);
  const [cat] = await db.insert(foodCategories).values({ collegeId: c.collegeId, name: b.name, sortOrder: 99 }).onConflictDoNothing().returning();
  res.status(201).json(cat ?? (await db.select().from(foodCategories).where(and(eq(foodCategories.collegeId, c.collegeId), eq(foodCategories.name, b.name))))[0]);
});

// ───── stock ─────
const stockBody = z.object({
  foodItemId: z.string().uuid().optional(), ingredientId: z.string().uuid().optional(),
  stockDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(() => todayStr()),
  received: z.number().min(0).default(0), used: z.number().min(0).default(0), wastage: z.number().min(0).default(0),
  minThreshold: z.number().min(0).optional(), remarks: z.string().max(200).optional(),
});

staffRouter.post('/canteens/:id/stock', async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, 'canManageStock');
  const b = stockBody.parse(req.body);
  const entry = await db.transaction((tx) => recordStockEntry(tx, { canteenId: c.id, userId: req.user!.id, ...b }));
  emitToCanteen(c.id, 'stock:update', { canteenId: c.id });
  res.status(201).json(entry);
});

staffRouter.post('/canteens/:id/ingredients', async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, 'canManageStock');
  const b = z.object({ name: z.string().trim().min(2), unit: z.string().default('kg'), minThreshold: z.number().min(0).default(0) }).parse(req.body);
  const [i] = await db.insert(ingredients).values({ canteenId: c.id, name: b.name, unit: b.unit, minThreshold: String(b.minThreshold) }).returning()
    .catch((e) => { if (e?.cause?.code === '23505') throw bad('Ingredient already exists', 'DUPLICATE'); throw e; });
  res.status(201).json(i);
});

staffRouter.get('/canteens/:id/stock/dashboard', async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, ['canManageStock', 'canManageMenu']);
  const today = todayStr();
  const foods = await db.select().from(foodItems).where(eq(foodItems.canteenId, c.id)).orderBy(asc(foodItems.name));
  const ings = await db.select().from(ingredients).where(eq(ingredients.canteenId, c.id)).orderBy(asc(ingredients.name));
  const sums = await db.select({ foodItemId: dailyStockEntries.foodItemId, ingredientId: dailyStockEntries.ingredientId,
    opening: sql<string>`(array_agg(${dailyStockEntries.openingStock} order by ${dailyStockEntries.createdAt} asc))[1]`,
    received: sql<string>`sum(${dailyStockEntries.received})`, used: sql<string>`sum(${dailyStockEntries.used})`, wastage: sql<string>`sum(${dailyStockEntries.wastage})` })
    .from(dailyStockEntries).where(and(eq(dailyStockEntries.canteenId, c.id), eq(dailyStockEntries.stockDate, today))).groupBy(dailyStockEntries.foodItemId, dailyStockEntries.ingredientId);
  const todayFor = (k: 'foodItemId' | 'ingredientId', id: string) => sums.find((s) => s[k] === id);
  const state = (q: number, t: number) => (q <= 0 ? 'OUT' : q <= t ? 'LOW' : 'OK');
  const food = foods.map((f) => { const s = todayFor('foodItemId', f.id); return { id: f.id, name: f.name, available: f.availableQty, threshold: f.lowStockThreshold, state: state(f.availableQty, f.lowStockThreshold),
    today: s && { opening: Number(s.opening), received: Number(s.received), used: Number(s.used), wastage: Number(s.wastage) } }; });
  const ing = ings.map((i) => { const s = todayFor('ingredientId', i.id); return { id: i.id, name: i.name, unit: i.unit, available: Number(i.currentQty), threshold: Number(i.minThreshold), state: state(Number(i.currentQty), Number(i.minThreshold)),
    today: s && { opening: Number(s.opening), received: Number(s.received), used: Number(s.used), wastage: Number(s.wastage) } }; });
  res.json({ date: today, food, ingredients: ing, lowStock: [...food, ...ing].filter((x) => x.state !== 'OK') });
});

staffRouter.get('/canteens/:id/stock/history', async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, ['canManageStock', 'canManageMenu']);
  const q = z.object({ from: z.string().optional(), to: z.string().optional(), foodItemId: z.string().uuid().optional(), ingredientId: z.string().uuid().optional() }).parse(req.query);
  res.json(await db.select({ e: dailyStockEntries, enteredBy: users.fullName, foodName: foodItems.name, ingredientName: ingredients.name }).from(dailyStockEntries)
    .innerJoin(users, eq(users.id, dailyStockEntries.enteredById)).leftJoin(foodItems, eq(foodItems.id, dailyStockEntries.foodItemId)).leftJoin(ingredients, eq(ingredients.id, dailyStockEntries.ingredientId))
    .where(and(eq(dailyStockEntries.canteenId, c.id), q.from ? gte(dailyStockEntries.stockDate, q.from) : undefined, q.to ? lte(dailyStockEntries.stockDate, q.to) : undefined,
      q.foodItemId ? eq(dailyStockEntries.foodItemId, q.foodItemId) : undefined, q.ingredientId ? eq(dailyStockEntries.ingredientId, q.ingredientId) : undefined))
    .orderBy(desc(dailyStockEntries.createdAt)).limit(300));
});

staffRouter.get('/canteens/:id/stock/transactions', async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, ['canManageStock', 'canManageMenu']);
  res.json(await db.select().from(stockTransactions).where(eq(stockTransactions.canteenId, c.id)).orderBy(desc(stockTransactions.createdAt)).limit(300));
});

staffRouter.get('/canteens/:id/stock/report', async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id, ['canManageStock', 'canManageMenu']);
  const q = z.object({ from: z.string().optional(), to: z.string().optional() }).parse(req.query);
  res.json(await db.select({ date: dailyStockEntries.stockDate, received: sql<string>`sum(${dailyStockEntries.received})`, used: sql<string>`sum(${dailyStockEntries.used})`, wastage: sql<string>`sum(${dailyStockEntries.wastage})`, entries: sql<number>`count(*)::int` })
    .from(dailyStockEntries).where(and(eq(dailyStockEntries.canteenId, c.id), q.from ? gte(dailyStockEntries.stockDate, q.from) : undefined, q.to ? lte(dailyStockEntries.stockDate, q.to) : undefined))
    .groupBy(dailyStockEntries.stockDate).orderBy(desc(dailyStockEntries.stockDate)));
});

// ───── notifications ─────
staffRouter.get('/notifications', async (req, res) => {
  const u = req.user!; const canteenIds = u.roles.includes('COLLEGE_ADMIN')
    ? (await db.select({ id: schema.canteens.id }).from(schema.canteens).where(eq(schema.canteens.collegeId, u.collegeId!))).map((x) => x.id) : [...u.perms.keys()];
  const conds = [eq(notifications.userId, u.id)]; if (canteenIds.length) conds.push(sql`${notifications.canteenId} in (${sql.join(canteenIds.map((i) => sql`${i}`), sql`,`)})`);
  res.json(await db.select().from(notifications).where(or(...conds)).orderBy(desc(notifications.createdAt)).limit(50));
});
staffRouter.post('/notifications/:id/read', async (req, res) => { await db.update(notifications).set({ isRead: true }).where(and(eq(notifications.id, req.params.id), eq(notifications.userId, req.user!.id))); res.json({ ok: true }); });

// ───── daily closing time ─────
const dailyHoursTime = z.string().regex(TIME_RE, 'Time must be in HH:MM (24-hour) format');
const dailyHoursQuery = z.object({ date: z.string().refine(isValidDateStr, 'Date must be a valid YYYY-MM-DD').optional() });
const dailyHoursBody = z.object({
  date: z.string().refine(isValidDateStr, 'Date must be a valid YYYY-MM-DD').optional(),
  openingTime: dailyHoursTime.optional(),
  closingTime: dailyHoursTime,
});

staffRouter.get('/canteens/:id/daily-hours', async (req, res) => {
  const c = await canteenAccess(req.user!, req.params.id);
  const q = dailyHoursQuery.parse(req.query);
  const scheduleDate = q.date ?? localDateInTz(new Date(), CANTEEN_TZ);
  const hours = await resolveEffectiveDailyHours(db, c.id, scheduleDate);
  res.json(hours);
});

staffRouter.put('/canteens/:id/daily-hours', async (req, res) => {
  const user = req.user!;
  if (!hasRole(user, 'FOOD_COUNTER')) {
    throw forbidden('Only FOOD_COUNTER staff can update daily closing time', 'FORBIDDEN');
  }
  const b = dailyHoursBody.parse(req.body);
  const now = new Date();
  const todayIst = localDateInTz(now, CANTEEN_TZ);
  const scheduleDate = b.date ?? todayIst;
  if (scheduleDate !== todayIst) {
    throw bad('Daily closing time can only be updated for today in Asia/Kolkata', 'INVALID_SCHEDULE_DATE');
  }

  const result = await db.transaction(async (tx) => {
    // Lock the canteen row FOR UPDATE so concurrent collection confirmations (which take FOR SHARE) serialize cleanly.
    const [canteen] = await tx.select().from(canteens).where(eq(canteens.id, req.params.id)).for('update');
    if (!canteen) throw notFound('Canteen not found');
    if (user.collegeId !== canteen.collegeId) throw forbidden('Different college', 'WRONG_COLLEGE');
    if (!user.perms.has(canteen.id)) throw forbidden('No access to this canteen', 'WRONG_CANTEEN');

    const [existing] = await tx
      .select()
      .from(canteenDailyHours)
      .where(and(eq(canteenDailyHours.canteenId, canteen.id), eq(canteenDailyHours.scheduleDate, scheduleDate)))
      .for('update');

    const nextOpening = b.openingTime ?? existing?.openingTime ?? canteen.regularOpeningTime;
    const nextClosing = b.closingTime;
    if (nextOpening >= nextClosing) {
      throw bad('closingTime must be after openingTime', 'INVALID_HOURS');
    }

    const [saved] = await tx
      .insert(canteenDailyHours)
      .values({
        canteenId: canteen.id,
        scheduleDate,
        openingTime: nextOpening,
        closingTime: nextClosing,
        updatedById: user.id,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [canteenDailyHours.canteenId, canteenDailyHours.scheduleDate],
        set: {
          openingTime: nextOpening,
          closingTime: nextClosing,
          updatedById: user.id,
          updatedAt: now,
        },
      })
      .returning();

    return {
      canteen,
      existing,
      saved,
      effective: buildEffectiveDailyHours(canteen, saved, scheduleDate, now),
    };
  });

  await audit(
    user.id,
    result.canteen.collegeId,
    'CANTEEN_DAILY_HOURS_UPDATED',
    'canteen_daily_hours',
    result.saved.id,
    {
      canteenId: result.canteen.id,
      scheduleDate,
      regularOpeningTime: result.canteen.regularOpeningTime,
      regularClosingTime: result.canteen.regularClosingTime,
      previousOpeningTime: result.existing?.openingTime ?? null,
      previousClosingTime: result.existing?.closingTime ?? null,
      effectivePreviousClosingTime: result.existing?.closingTime ?? result.canteen.regularClosingTime,
      openingTime: result.saved.openingTime,
      closingTime: result.saved.closingTime,
      isEarlyClosing: result.saved.closingTime < result.canteen.regularClosingTime,
      isExtended: result.saved.closingTime > result.canteen.regularClosingTime,
      timezone: CANTEEN_TZ,
    },
  );

  emitToCanteen(result.canteen.id, 'hours:update', {
    canteenId: result.canteen.id,
    scheduleDate,
    openingTime: result.saved.openingTime,
    closingTime: result.saved.closingTime,
    effectiveClosingAt: result.effective.effectiveClosingAt.toISOString(),
  });

  res.json(result.effective);
});
