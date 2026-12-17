import type { Request, Response, NextFunction } from 'express';
import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { COOKIE, readSession } from '../lib/session.js';
import { forbidden, notFound, unauthorized } from '../lib/errors.js';

export type RoleCode = (typeof schema.roleCode.enumValues)[number];
export type Perm = typeof schema.staffCanteenPermissions.$inferSelect;
export interface AuthUser {
  id: string; collegeId: string | null; fullName: string; email: string;
  roles: RoleCode[]; perms: Map<string, Perm>; assignedCanteenId: string | null;
}
declare global { namespace Express { interface Request { user?: AuthUser } } }

export async function loadUser(userId: string): Promise<AuthUser | null> {
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
  if (!u || u.status !== 'ACTIVE') return null; // deactivation takes effect immediately
  const rr = await db.select({ code: schema.roles.code }).from(schema.userRoles)
    .innerJoin(schema.roles, eq(schema.roles.id, schema.userRoles.roleId)).where(eq(schema.userRoles.userId, u.id));
  const pp = await db.select().from(schema.staffCanteenPermissions).where(eq(schema.staffCanteenPermissions.userId, u.id));
  return { id: u.id, collegeId: u.collegeId, fullName: u.fullName, email: u.email, roles: rr.map((r) => r.code),
    perms: new Map(pp.map((p) => [p.canteenId, p])), assignedCanteenId: u.assignedCanteenId };
}

/** Attaches req.user when a valid session exists; never rejects. */
export async function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  if (req.user) return next();
  const uid = readSession(req.cookies?.[COOKIE]);
  if (uid) req.user = (await loadUser(uid)) ?? undefined;
  next();
}
export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(unauthorized());
  next();
}
export const hasRole = (u: AuthUser, ...r: RoleCode[]) => u.roles.some((x) => r.includes(x));
export function requireRole(...roles: RoleCode[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized());
    if (!hasRole(req.user, ...roles)) return next(forbidden());
    next();
  };
}

type PermKey = 'canBill' | 'canManageMenu' | 'canManageStock' | 'canCollect' | 'canKitchen';
/**
 * Central tenant + permission check. Super admin: any canteen. College admin: any canteen of own college.
 * Operational staff: needs an explicit per-canteen permission row (and the specific flag, if given).
 */
export async function canteenAccess(user: AuthUser, canteenId: string, need?: PermKey | PermKey[]) {
  const [c] = await db.select().from(schema.canteens).where(eq(schema.canteens.id, canteenId));
  if (!c) throw notFound('Canteen not found');
  if (hasRole(user, 'SUPER_ADMIN')) return c;
  if (user.collegeId !== c.collegeId) throw forbidden('Different college', 'WRONG_COLLEGE');
  if (hasRole(user, 'COLLEGE_ADMIN')) return c;
  const p = user.perms.get(canteenId);
  if (!p) throw forbidden('No access to this canteen', 'WRONG_CANTEEN');
  if (need) {
    const list = Array.isArray(need) ? need : [need];
    if (!list.some((k) => p[k])) throw forbidden('Missing permission', 'MISSING_PERMISSION');
  }
  return c;
}
