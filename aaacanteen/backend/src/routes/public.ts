import { Router } from 'express';
import { and, asc, eq, ilike, sql, or, notExists, exists } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { notFound } from '../lib/errors.js';
import { todayStr } from '../lib/util.js';

const { colleges, collegeThemes, canteens, departments, foodItems, foodCategories, dailyMenus, dailyMenuItems } = schema;
export const publicRouter = Router();

publicRouter.get('/colleges', async (_req, res) => {
  const rows = await db.select({ id: colleges.id, name: colleges.name, code: colleges.code, logoUrl: colleges.logoUrl, address: colleges.address, theme: collegeThemes })
    .from(colleges).leftJoin(collegeThemes, eq(collegeThemes.collegeId, colleges.id)).where(eq(colleges.isActive, true)).orderBy(asc(colleges.name));
  res.json(rows);
});
publicRouter.get('/colleges/:id', async (req, res) => {
  const [c] = await db.select().from(colleges).where(and(eq(colleges.id, req.params.id), eq(colleges.isActive, true)));
  if (!c) throw notFound('College not found');
  const [theme] = await db.select().from(collegeThemes).where(eq(collegeThemes.collegeId, c.id));
  res.json({ ...c, theme });
});
publicRouter.get('/colleges/:id/canteens', async (req, res) => {
  res.json(await db.select().from(canteens).where(and(eq(canteens.collegeId, req.params.id), eq(canteens.isActive, true))).orderBy(asc(canteens.name)));
});
publicRouter.get('/colleges/:id/departments', async (req, res) => {
  res.json(await db.select().from(departments).where(eq(departments.collegeId, req.params.id)).orderBy(asc(departments.name)));
});
publicRouter.get('/colleges/:id/categories', async (req, res) => {
  res.json(await db.select().from(foodCategories).where(eq(foodCategories.collegeId, req.params.id)).orderBy(asc(foodCategories.sortOrder)));
});

/**
 * Customer menu for ONE canteen. Visible = published, and either not tied to any daily menu,
 * or listed on today's published daily menu. Other canteens' items are never returned.
 */
publicRouter.get('/canteens/:id/menu', async (req, res) => {
  const [c] = await db.select().from(canteens).where(and(eq(canteens.id, req.params.id), eq(canteens.isActive, true)));
  if (!c) throw notFound('Canteen not found');
  const q = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const cat = typeof req.query.categoryId === 'string' ? req.query.categoryId : '';
  const today = todayStr();
  const anyRows = sql`exists (select 1 from daily_menu_items d where d.food_item_id = ${foodItems.id})`;
  const todayRow = sql`exists (select 1 from daily_menu_items d join daily_menus m on m.id = d.daily_menu_id where d.food_item_id = ${foodItems.id} and m.menu_date = ${today} and m.is_published)`;
  const items = await db.select({
    id: foodItems.id, name: foodItems.name, description: foodItems.description, price: foodItems.price, imageUrl: foodItems.imageUrl,
    isVeg: foodItems.isVeg, categoryId: foodItems.categoryId, categoryName: foodCategories.name, availableQty: foodItems.availableQty, isSoldOut: foodItems.isSoldOut,
  }).from(foodItems).leftJoin(foodCategories, eq(foodCategories.id, foodItems.categoryId))
    .where(and(eq(foodItems.canteenId, c.id), eq(foodItems.isPublished, true), sql`(not ${anyRows} or ${todayRow})`,
      q ? ilike(foodItems.name, `%${q.replace(/[%_]/g, '')}%`) : undefined, cat ? eq(foodItems.categoryId, cat) : undefined))
    .orderBy(asc(foodCategories.sortOrder), asc(foodItems.name));
  res.json({ canteen: c, items: items.map((i) => ({ ...i, available: !i.isSoldOut && i.availableQty > 0 })) });
});
