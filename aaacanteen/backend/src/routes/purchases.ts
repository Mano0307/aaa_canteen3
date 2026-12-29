import { Router, type Request } from 'express';
import { z } from 'zod';
import { and, asc, eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { bad } from '../lib/errors.js';
import { hasRole, requireRole } from '../middleware/auth.js';

const { suppliers } = schema;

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
  phone: z.string().trim().max(20).nullable().optional(),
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
