// Creates the platform super admin on a fresh production database.
// Usage: npm run create-super-admin -- <email> "<full name>" <password (8+ chars)>
import 'dotenv/config';
import argon2 from 'argon2';
import { eq } from 'drizzle-orm';
import { db, pool, schema } from '../src/db/index.js';

const [email, fullName, password] = process.argv.slice(2);
if (!email || !fullName || !password || password.length < 8) {
  console.error('Usage: npm run create-super-admin -- <email> "<full name>" <password (8+ chars)>');
  process.exit(1);
}
await db.insert(schema.roles).values({ code: 'SUPER_ADMIN', name: 'Super Admin' }).onConflictDoNothing();
const [role] = await db.select().from(schema.roles).where(eq(schema.roles.code, 'SUPER_ADMIN'));
const [existing] = await db.select().from(schema.users).where(eq(schema.users.email, email.toLowerCase()));
if (existing) {
  console.error(`A user with ${email} already exists. Nothing changed.`);
} else {
  const [u] = await db.insert(schema.users).values({ email: email.toLowerCase(), fullName, passwordHash: await argon2.hash(password), status: 'ACTIVE', approvedAt: new Date() }).returning();
  await db.insert(schema.userRoles).values({ userId: u.id, roleId: role.id });
  console.log(`Super admin created: ${email}`);
}
await pool.end();
