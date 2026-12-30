import { Router, type Request } from 'express';
import { z } from 'zod';
import argon2 from 'argon2';
import { and, asc, desc, eq, gte, lte, sql, inArray } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { bad, forbidden, notFound, conflict } from '../lib/errors.js';
import { hasRole, requireRole, type RoleCode } from '../middleware/auth.js';
import { audit } from '../lib/audit.js';
import { todayStr } from '../lib/util.js';

const {
  users,
  roles,
  userRoles,
  staffCanteenPermissions,
  canteens,
  departments,
  colleges,
  collegeThemes,
  orders,
  foodItems,
  payments,
  ingredients,
  orderStockReservations,
  orderStockReservationItems,
  orderStockReservationBatches,
  inventoryBatches,
} = schema;
export const adminRouter = Router();
adminRouter.use(requireRole('COLLEGE_ADMIN', 'SUPER_ADMIN'));

/** College the admin is operating on. College admins are pinned to their own college. */
function scope(req: Request): string {
  const u = req.user!;
  if (hasRole(u, 'SUPER_ADMIN')) {
    const id = (req.query.collegeId ?? req.body?.collegeId) as string | undefined;
    if (!id) throw bad('collegeId is required for super admin');
    return id;
  }
  return u.collegeId!;
}
const PERM_DEFAULTS: Record<string, Partial<typeof staffCanteenPermissions.$inferInsert>> = {
  FOOD_COUNTER: { canBill: true, canManageMenu: true, canManageStock: true, canCollect: true },
  CANTEEN_OPERATIONS: { canKitchen: true, canCollect: true },
  KITCHEN: { canKitchen: true },
  COLLECTION: { canCollect: true },
};
const ASSIGNABLE: RoleCode[] = ['STUDENT', 'TEACHER', 'FOOD_COUNTER', 'CANTEEN_OPERATIONS', 'KITCHEN', 'COLLECTION', 'COLLEGE_ADMIN'];
const permBody = z.object({ canBill: z.boolean(), canManageMenu: z.boolean(), canManageStock: z.boolean(), canCollect: z.boolean(), canKitchen: z.boolean() }).partial();

async function targetUser(req: Request, id: string) {
  const [t] = await db.select().from(users).where(eq(users.id, id));
  if (!t || t.collegeId !== scope(req)) throw notFound('User not found'); // other colleges' users look nonexistent
  return t;
}

adminRouter.get('/overview', async (req, res) => {
  const cid = scope(req); const today = todayStr(); const tz = process.env.APP_TZ || 'Asia/Kolkata';
  const [{ pending }] = await db.select({ pending: sql<number>`count(*)::int` }).from(users).where(and(eq(users.collegeId, cid), eq(users.status, 'PENDING')));
  const [o] = await db.select({ n: sql<number>`count(*)::int`, sales: sql<string>`coalesce(sum(${orders.total}) filter (where ${orders.status} <> 'CANCELLED'),0)` })
    .from(orders).innerJoin(canteens, eq(canteens.id, orders.canteenId)).where(and(eq(canteens.collegeId, cid), sql`(${orders.placedAt} at time zone ${tz})::date = ${today}`));
  const low = await db.select({ id: foodItems.id, name: foodItems.name, canteen: canteens.name, qty: foodItems.availableQty, threshold: foodItems.lowStockThreshold })
    .from(foodItems).innerJoin(canteens, eq(canteens.id, foodItems.canteenId)).where(and(eq(canteens.collegeId, cid), eq(foodItems.isPublished, true), sql`${foodItems.availableQty} <= ${foodItems.lowStockThreshold}`));
  res.json({ pendingApprovals: pending, ordersToday: o.n, salesToday: o.sales, lowStock: low });
});

adminRouter.get('/users', async (req, res) => {
  const q = z.object({ status: z.enum(['PENDING', 'ACTIVE', 'REJECTED', 'DEACTIVATED']).optional(), requestedRole: z.string().optional() }).parse(req.query);
  const rows = await db.select().from(users).where(and(eq(users.collegeId, scope(req)), q.status ? eq(users.status, q.status) : undefined)).orderBy(desc(users.createdAt)).limit(300);
  const rr = rows.length ? await db.select({ userId: userRoles.userId, code: roles.code }).from(userRoles).innerJoin(roles, eq(roles.id, userRoles.roleId)).where(inArray(userRoles.userId, rows.map((r) => r.id))) : [];
  res.json(rows.map(({ passwordHash, ...u }) => ({ ...u, roles: rr.filter((r) => r.userId === u.id).map((r) => r.code) })));
});

/** Authorised creation of operational staff (or faculty/college admin by super admin). */
adminRouter.post('/users', async (req, res) => {
  const cid = scope(req);
  const b = z.object({
    fullName: z.string().trim().min(2).max(100),
    email: z.string().trim().toLowerCase().email(),
    phone: z.string().trim().regex(/^[+\d][\d\s-]{7,14}$/, 'Invalid phone').optional(),
    password: z.string().min(8).regex(/[A-Za-z]/, 'Needs a letter').regex(/\d/, 'Needs a digit'),
    role: z.enum(['STUDENT', 'TEACHER', 'FOOD_COUNTER', 'CANTEEN_OPERATIONS', 'KITCHEN', 'COLLECTION', 'COLLEGE_ADMIN']),
    departmentId: z.string().uuid().optional(),
    employeeId: z.string().trim().min(2).max(30).optional(),
    designation: z.string().trim().min(2).max(60).optional(),
    canteenId: z.string().uuid().optional(),
    permissions: permBody.optional(),
  }).parse(req.body);
  if (b.role === 'COLLEGE_ADMIN' && !hasRole(req.user!, 'SUPER_ADMIN')) throw forbidden('Only a super admin can create college admins');
  const operational = !!PERM_DEFAULTS[b.role];
  if (operational && !b.canteenId) throw bad('Operational staff need an assigned canteen');
  if (b.canteenId) {
    const [c] = await db.select().from(canteens).where(and(eq(canteens.id, b.canteenId), eq(canteens.collegeId, cid)));
    if (!c) throw bad('Canteen does not belong to this college');
  }
  if (b.departmentId) {
    const [d] = await db.select().from(departments).where(and(eq(departments.id, b.departmentId), eq(departments.collegeId, cid)));
    if (!d) throw bad('Department does not belong to this college');
  }
  const hash = await argon2.hash(b.password);
  const created = await db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({
      collegeId: cid, departmentId: b.departmentId, fullName: b.fullName, email: b.email, phone: b.phone,
      passwordHash: hash, status: 'ACTIVE', requestedRole: b.role,
      employeeId: b.employeeId, designation: b.designation, assignedCanteenId: operational ? b.canteenId : undefined,
      approvedById: req.user!.id, approvedAt: new Date(),
    }).returning();
    const [r] = await tx.select().from(roles).where(eq(roles.code, b.role));
    await tx.insert(userRoles).values({ userId: u.id, roleId: r.id, grantedById: req.user!.id });
    if (operational) {
      const merged = Object.assign({}, PERM_DEFAULTS[b.role], b.permissions ?? {});
      await tx.insert(staffCanteenPermissions).values({ userId: u.id, canteenId: b.canteenId!, canBill: false, canManageMenu: false, canManageStock: false, canCollect: false, canKitchen: false, ...merged });
    }
    return u;
  }).catch((e: any) => {
    if (e?.cause?.code === '23505' || e?.code === '23505') throw conflict('Email or employee ID already registered', 'DUPLICATE');
    throw e;
  });
  await audit(req.user!.id, cid, 'STAFF_CREATED', 'user', created.id, { role: b.role, canteenId: b.canteenId });
  const { passwordHash, ...safe } = created;
  res.status(201).json({ ...safe, roles: [b.role] });
});

adminRouter.post('/users/:id/approve', async (req, res) => {
  const t = await targetUser(req, req.params.id);
  const b = z.object({ roles: z.array(z.enum(['STUDENT', 'TEACHER', 'FOOD_COUNTER', 'CANTEEN_OPERATIONS', 'KITCHEN', 'COLLECTION', 'COLLEGE_ADMIN'])).min(1).optional(), canteenId: z.string().uuid().optional(), permissions: permBody.optional() }).parse(req.body ?? {});
  const grant = (b.roles ?? (t.requestedRole && ASSIGNABLE.includes(t.requestedRole) ? [t.requestedRole] : [])) as RoleCode[];
  if (!grant.length) throw bad('No role to assign');
  if (grant.includes('COLLEGE_ADMIN') && !hasRole(req.user!, 'SUPER_ADMIN')) throw forbidden('Only a super admin can create college admins');
  const operational = grant.filter((r) => PERM_DEFAULTS[r]);
  const canteenId = b.canteenId ?? t.assignedCanteenId;
  if (operational.length) {
    if (!canteenId) throw bad('Operational staff need an assigned canteen');
    const [c] = await db.select().from(canteens).where(and(eq(canteens.id, canteenId), eq(canteens.collegeId, t.collegeId!)));
    if (!c) throw bad('Canteen does not belong to this college');
  }
  await db.transaction(async (tx) => {
    const rs = await tx.select().from(roles).where(inArray(roles.code, grant));
    await tx.insert(userRoles).values(rs.map((r) => ({ userId: t.id, roleId: r.id, grantedById: req.user!.id }))).onConflictDoNothing();
    if (operational.length) {
      const merged = Object.assign({}, ...operational.map((r) => PERM_DEFAULTS[r]), b.permissions ?? {});
      await tx.insert(staffCanteenPermissions).values({ userId: t.id, canteenId: canteenId!, canBill: false, canManageMenu: false, canManageStock: false, canCollect: false, canKitchen: false, ...merged })
        .onConflictDoUpdate({ target: [staffCanteenPermissions.userId, staffCanteenPermissions.canteenId], set: merged });
      await tx.update(users).set({ assignedCanteenId: canteenId }).where(eq(users.id, t.id));
    }
    await tx.update(users).set({ status: 'ACTIVE', approvedById: req.user!.id, approvedAt: new Date() }).where(eq(users.id, t.id));
  });
  await audit(req.user!.id, t.collegeId, 'USER_APPROVED', 'user', t.id, { roles: grant, canteenId });
  res.json({ ok: true, roles: grant });
});

adminRouter.post('/users/:id/reject', async (req, res) => {
  const t = await targetUser(req, req.params.id);
  if (t.status !== 'PENDING') throw conflict('Only pending accounts can be rejected');
  await db.update(users).set({ status: 'REJECTED' }).where(eq(users.id, t.id));
  await audit(req.user!.id, t.collegeId, 'USER_REJECTED', 'user', t.id); res.json({ ok: true });
});
adminRouter.post('/users/:id/deactivate', async (req, res) => {
  const t = await targetUser(req, req.params.id);
  if (t.id === req.user!.id) throw bad('You cannot deactivate yourself');
  await db.update(users).set({ status: 'DEACTIVATED' }).where(eq(users.id, t.id));
  await audit(req.user!.id, t.collegeId, 'USER_DEACTIVATED', 'user', t.id); res.json({ ok: true });
});
adminRouter.post('/users/:id/activate', async (req, res) => {
  const t = await targetUser(req, req.params.id);
  const r = await db.select().from(userRoles).where(eq(userRoles.userId, t.id));
  if (!r.length) throw conflict('Approve this user (assign a role) first');
  await db.update(users).set({ status: 'ACTIVE' }).where(eq(users.id, t.id));
  await audit(req.user!.id, t.collegeId, 'USER_ACTIVATED', 'user', t.id); res.json({ ok: true });
});
adminRouter.put('/users/:id/permissions', async (req, res) => {
  const t = await targetUser(req, req.params.id);
  const b = z.object({ canteenId: z.string().uuid(), permissions: permBody }).parse(req.body);
  const [c] = await db.select().from(canteens).where(and(eq(canteens.id, b.canteenId), eq(canteens.collegeId, t.collegeId!)));
  if (!c) throw bad('Canteen does not belong to this college');
  await db.insert(staffCanteenPermissions).values({ userId: t.id, canteenId: c.id, ...b.permissions }).onConflictDoUpdate({ target: [staffCanteenPermissions.userId, staffCanteenPermissions.canteenId], set: b.permissions });
  await audit(req.user!.id, t.collegeId, 'PERMISSIONS_CHANGED', 'user', t.id, b); res.json({ ok: true });
});

// ───── canteens ─────
const canteenBody = z.object({ name: z.string().trim().min(2).max(80), location: z.string().max(120).optional(), imageUrl: z.string().max(300).nullable().optional(), description: z.string().max(300).optional(), isActive: z.boolean().optional(), isOpen: z.boolean().optional() });
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
adminRouter.get('/canteens', async (req, res) => res.json(await db.select().from(canteens).where(eq(canteens.collegeId, scope(req))).orderBy(asc(canteens.name))));
adminRouter.post('/canteens', async (req, res) => {
  const b = canteenBody.parse(req.body);
  const [c] = await db.insert(canteens).values({ ...b, collegeId: scope(req), slug: slugify(b.name) }).returning()
    .catch((e) => { if (e?.cause?.code === '23505') throw conflict('A canteen with this name exists', 'DUPLICATE'); throw e; });
  await audit(req.user!.id, c.collegeId, 'CANTEEN_CREATED', 'canteen', c.id); res.status(201).json(c);
});
adminRouter.put('/canteens/:id', async (req, res) => {
  const b = canteenBody.partial().parse(req.body);
  const [c] = await db.update(canteens).set(b).where(and(eq(canteens.id, req.params.id), eq(canteens.collegeId, scope(req)))).returning();
  if (!c) throw notFound('Canteen not found'); await audit(req.user!.id, c.collegeId, 'CANTEEN_UPDATED', 'canteen', c.id, b); res.json(c);
});

// ───── departments / theme / reports ─────
adminRouter.get('/departments', async (req, res) => res.json(await db.select().from(departments).where(eq(departments.collegeId, scope(req))).orderBy(asc(departments.name))));
adminRouter.post('/departments', async (req, res) => {
  const b = z.object({ name: z.string().trim().min(2), code: z.string().trim().min(1).max(10).transform((s) => s.toUpperCase()) }).parse(req.body);
  const [d] = await db.insert(departments).values({ ...b, collegeId: scope(req) }).returning().catch((e) => { if (e?.cause?.code === '23505') throw conflict('Department code exists', 'DUPLICATE'); throw e; });
  res.status(201).json(d);
});
adminRouter.delete('/departments/:id', async (req, res) => {
  const used = await db.select({ id: users.id }).from(users).where(eq(users.departmentId, req.params.id)).limit(1);
  if (used.length) throw conflict('Department has users');
  await db.delete(departments).where(and(eq(departments.id, req.params.id), eq(departments.collegeId, scope(req)))); res.json({ ok: true });
});

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
adminRouter.put('/theme', async (req, res) => {
  const b = z.object({ primary: hex, navy: hex, background: hex, surface: hex, accent: hex, gold: hex, text: hex }).partial().parse(req.body);
  const cid = scope(req);
  await db.insert(collegeThemes).values({ collegeId: cid, ...b }).onConflictDoUpdate({ target: collegeThemes.collegeId, set: b });
  if (typeof req.body.logoUrl === 'string') await db.update(colleges).set({ logoUrl: req.body.logoUrl }).where(eq(colleges.id, cid));
  res.json((await db.select().from(collegeThemes).where(eq(collegeThemes.collegeId, cid)))[0]);
});

adminRouter.get('/orders', async (req, res) => {
  const q = z.object({ from: z.string().optional(), to: z.string().optional(), canteenId: z.string().uuid().optional(), status: z.string().optional() }).parse(req.query);
  const tz = process.env.APP_TZ || 'Asia/Kolkata';
  res.json(await db.select({ o: orders, canteen: canteens.name }).from(orders).innerJoin(canteens, eq(canteens.id, orders.canteenId))
    .where(and(eq(canteens.collegeId, scope(req)), q.canteenId ? eq(orders.canteenId, q.canteenId) : undefined, q.status ? sql`${orders.status} = ${q.status}` : undefined,
      q.from ? sql`(${orders.placedAt} at time zone ${tz})::date >= ${q.from}` : undefined, q.to ? sql`(${orders.placedAt} at time zone ${tz})::date <= ${q.to}` : undefined)).orderBy(desc(orders.placedAt)).limit(300));
});

adminRouter.get('/reports/sales', async (req, res) => {
  const q = z.object({ from: z.string().optional(), to: z.string().optional() }).parse(req.query); const tz = process.env.APP_TZ || 'Asia/Kolkata';
  const tzLit = sql.raw(`'${tz.replace(/[^A-Za-z0-9_\/+-]/g, '')}'`); // literal so GROUP BY matches SELECT
  const day = sql<string>`(${orders.placedAt} at time zone ${tzLit})::date`;
  res.json(await db.select({ date: day, canteen: canteens.name, orders: sql<number>`count(*)::int`, sales: sql<string>`sum(${orders.total})` })
    .from(orders).innerJoin(canteens, eq(canteens.id, orders.canteenId))
    .where(and(eq(canteens.collegeId, scope(req)), sql`${orders.status} <> 'CANCELLED'`, q.from ? sql`${day} >= ${q.from}` : undefined, q.to ? sql`${day} <= ${q.to}` : undefined))
    .groupBy(day, canteens.name).orderBy(desc(day), canteens.name));
});

// Ingredient Cost of Goods Sold (COGS), based on FIFO batch allocations.
adminRouter.get('/reports/cogs', async (req, res) => {
  const q = z.object({
    from: z.string().optional(),
    to: z.string().optional(),
    canteenId: z.string().uuid().optional(),
  }).parse(req.query);

  const tz = process.env.APP_TZ || 'Asia/Kolkata';
  const tzLit = sql.raw(`'${tz.replace(/[^A-Za-z0-9_\/+-]/g, '')}'`);
  const day = sql<string>`(${orders.placedAt} at time zone ${tzLit})::date`;

  const rows = await db.select({
    date: day,
    canteen: canteens.name,
    orders: sql<number>`count(distinct ${orders.id})::int`,
    cogs: sql<string>`
      coalesce(
        sum(${orderStockReservationBatches.quantity} * ${inventoryBatches.costPerUnit})
          filter (where ${inventoryBatches.costPerUnit} is not null),
        0
      )::text
    `,
    uncostedQuantity: sql<string>`
      coalesce(
        sum(${orderStockReservationBatches.quantity})
          filter (where ${inventoryBatches.costPerUnit} is null),
        0
      )::text
    `,
    uncostedAllocations: sql<number>`
      count(*) filter (where ${inventoryBatches.costPerUnit} is null)::int
    `,
  })
    .from(orderStockReservationBatches)
    .innerJoin(
      orderStockReservationItems,
      eq(orderStockReservationItems.id, orderStockReservationBatches.reservationItemId),
    )
    .innerJoin(
      orderStockReservations,
      eq(orderStockReservations.id, orderStockReservationItems.reservationId),
    )
    .innerJoin(orders, eq(orders.id, orderStockReservations.orderId))
    .innerJoin(canteens, eq(canteens.id, orders.canteenId))
    .innerJoin(
      inventoryBatches,
      eq(inventoryBatches.id, orderStockReservationBatches.inventoryBatchId),
    )
    .where(and(
      eq(canteens.collegeId, scope(req)),
      eq(orderStockReservations.status, 'COMMITTED'),
      sql`${orders.status} <> 'CANCELLED'`,
      sql`exists (
        select 1 from ${payments}
        where ${payments.orderId} = ${orders.id}
          and ${payments.status} = 'PAID'
      )`,
      q.canteenId ? eq(orders.canteenId, q.canteenId) : undefined,
      q.from ? sql`${day} >= ${q.from}` : undefined,
      q.to ? sql`${day} <= ${q.to}` : undefined,
    ))
    .groupBy(day, canteens.name)
    .orderBy(desc(day), canteens.name);

  res.json(rows);
});

// List ingredients for purchase forms, scoped to the selected college.
adminRouter.get('/ingredients', async (req, res) => {
  const q = z.object({ canteenId: z.string().uuid().optional() }).parse(req.query);

  const rows = await db.select({
    id: ingredients.id,
    name: ingredients.name,
    canteenId: canteens.id,
    canteen: canteens.name,
    unit: ingredients.unit,
    available: ingredients.currentQty,
    threshold: ingredients.minThreshold,
  })
    .from(ingredients)
    .innerJoin(canteens, eq(canteens.id, ingredients.canteenId))
    .where(and(
      eq(canteens.collegeId, scope(req)),
      q.canteenId ? eq(ingredients.canteenId, q.canteenId) : undefined,
    ))
    .orderBy(canteens.name, ingredients.name);

  res.json(rows);
});
adminRouter.get('/inventory', async (req, res) => res.json(await db.select({ id: foodItems.id, name: foodItems.name, canteen: canteens.name, canteenId: canteens.id, qty: foodItems.availableQty, threshold: foodItems.lowStockThreshold, published: foodItems.isPublished, soldOut: foodItems.isSoldOut, price: foodItems.price })
  .from(foodItems).innerJoin(canteens, eq(canteens.id, foodItems.canteenId)).where(eq(canteens.collegeId, scope(req))).orderBy(canteens.name, foodItems.name)));

// ───── super admin: platform level ─────
export const superRouter = Router();
superRouter.use(requireRole('SUPER_ADMIN'));
superRouter.get('/colleges', async (_req, res) => res.json(await db.select().from(colleges).orderBy(asc(colleges.name))));
superRouter.post('/colleges', async (req, res) => {
  const b = z.object({ name: z.string().trim().min(3), code: z.string().trim().min(2).max(12).transform((s) => s.toUpperCase()), emailDomain: z.string().toLowerCase().optional(), logoUrl: z.string().optional(), address: z.string().optional(),
    theme: z.object({ primary: hex, navy: hex, background: hex, surface: hex, accent: hex, gold: hex, text: hex }).partial().optional(),
    admin: z.object({ fullName: z.string().min(2), email: z.string().email().toLowerCase(), phone: z.string().optional(), password: z.string().min(8) }) }).parse(req.body);
  const hash = await argon2.hash(b.admin.password);
  const out = await db.transaction(async (tx) => {
    const [c] = await tx.insert(colleges).values({ name: b.name, code: b.code, emailDomain: b.emailDomain, logoUrl: b.logoUrl, address: b.address }).returning();
    await tx.insert(collegeThemes).values({ collegeId: c.id, ...(b.theme ?? {}) });
    const [u] = await tx.insert(users).values({ collegeId: c.id, fullName: b.admin.fullName, email: b.admin.email, phone: b.admin.phone, passwordHash: hash, status: 'ACTIVE', approvedById: req.user!.id, approvedAt: new Date(), requestedRole: 'COLLEGE_ADMIN' }).returning();
    const [r] = await tx.select().from(roles).where(eq(roles.code, 'COLLEGE_ADMIN'));
    await tx.insert(userRoles).values({ userId: u.id, roleId: r.id, grantedById: req.user!.id });
    return c;
  }).catch((e) => { if (e?.cause?.code === '23505') throw conflict('College code or admin email already exists', 'DUPLICATE'); throw e; });
  await audit(req.user!.id, out.id, 'COLLEGE_CREATED', 'college', out.id); res.status(201).json(out);
});
superRouter.put('/colleges/:id', async (req, res) => {
  const b = z.object({ name: z.string().min(3).optional(), emailDomain: z.string().toLowerCase().nullable().optional(), logoUrl: z.string().nullable().optional(), address: z.string().optional(), isActive: z.boolean().optional() }).parse(req.body);
  const [c] = await db.update(colleges).set(b).where(eq(colleges.id, req.params.id)).returning(); if (!c) throw notFound('College not found');
  await audit(req.user!.id, c.id, 'COLLEGE_UPDATED', 'college', c.id, b); res.json(c);
});
superRouter.get('/overview', async (_req, res) => {
  const [r] = await db.select({ colleges: sql<number>`(select count(*)::int from colleges)`, canteens: sql<number>`(select count(*)::int from canteens)`, users: sql<number>`(select count(*)::int from users)`, orders: sql<number>`(select count(*)::int from orders)` }).from(sql`(select 1) t`);
  res.json(r);
});
