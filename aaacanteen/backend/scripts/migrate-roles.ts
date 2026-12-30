import 'dotenv/config';
import { eq } from 'drizzle-orm';
import { db, pool, schema } from '../src/db/index.js';

// Moves old CANTEEN_OPERATIONS and COLLECTION accounts to the new roles.
// Operations staff become KITCHEN. Collection staff become FOOD_COUNTER (with canCollect).
const roleId = async (code: string) => (await db.select().from(schema.roles).where(eq(schema.roles.code, code as any)))[0].id;

async function move(from: string, to: string, perms: Record<string, boolean>) {
  const users = await db.select({ id: schema.users.id }).from(schema.userRoles)
    .innerJoin(schema.roles, eq(schema.roles.id, schema.userRoles.roleId))
    .innerJoin(schema.users, eq(schema.users.id, schema.userRoles.userId))
    .where(eq(schema.roles.code, from as any));
  const to_id = await roleId(to);
  for (const u of users) {
    await db.delete(schema.userRoles).where(eq(schema.userRoles.userId, u.id));
    await db.insert(schema.userRoles).values({ userId: u.id, roleId: to_id });
    await db.update(schema.users).set({ requestedRole: to as any }).where(eq(schema.users.id, u.id));
    await db.update(schema.staffCanteenPermissions).set(perms).where(eq(schema.staffCanteenPermissions.userId, u.id));
  }
  console.log(`${from} -> ${to}: ${users.length} account(s) moved`);
}

await move('CANTEEN_OPERATIONS', 'KITCHEN', { canKitchen: true, canBill: false, canManageMenu: false, canManageStock: false, canCollect: false });
await move('COLLECTION', 'FOOD_COUNTER', { canCollect: true, canBill: false, canManageMenu: false, canManageStock: false, canKitchen: false });
await pool.end();