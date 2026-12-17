import request from 'supertest';
import { createApp } from '../src/app.js';
import { db, schema } from '../src/db/index.js';
import { eq } from 'drizzle-orm';

export const app = createApp();
export const PW = 'Demo@1234';
export async function login(email: string, password = PW) {
  const agent = request.agent(app);
  const r = await agent.post('/api/auth/login').send({ email, password });
  if (r.status !== 200) throw new Error(`login ${email} -> ${r.status} ${JSON.stringify(r.body)}`);
  return agent;
}
export async function ids() {
  const [college] = await db.select().from(schema.colleges).where(eq(schema.colleges.code, 'AAACET'));
  const cs = await db.select().from(schema.canteens).where(eq(schema.canteens.collegeId, college.id));
  const depts = await db.select().from(schema.departments).where(eq(schema.departments.collegeId, college.id));
  return { college, oxford: cs.find((c) => c.slug === 'oxford-block')!, cambridge: cs.find((c) => c.slug === 'cambridge-block')!, dept: depts[0] };
}
export async function food(canteenId: string, name: string) {
  return (await db.select().from(schema.foodItems).where(eq(schema.foodItems.canteenId, canteenId))).find((f) => f.name === name)!;
}
export const guest = { name: 'Guest One', phone: '9000000001' };
