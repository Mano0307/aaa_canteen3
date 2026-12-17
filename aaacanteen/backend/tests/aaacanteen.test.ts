import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { eq, and } from 'drizzle-orm';
import { db, pool, schema } from '../src/db/index.js';
import { resetDatabase, runSeed } from '../src/seed.js';
import { app, login, ids, food, guest, PW } from './helpers.js';
import { getLastTestOtp } from '../src/lib/email.js';

let G: Awaited<ReturnType<typeof ids>>;
beforeAll(async () => { await resetDatabase(); await runSeed(); G = await ids(); });
afterAll(async () => { await pool.end(); });

const orderBody = (canteenId: string, foodItemId: string, quantity = 1, extra: any = {}) => ({ canteenId, items: [{ foodItemId, quantity }], paymentMethod: 'CASH', guest, ...extra });

describe('public browsing & canteen separation', () => {
  it('lists colleges with theme and canteens', async () => {
    const r = await request(app).get('/api/colleges'); expect(r.status).toBe(200);
    expect(r.body[0].name).toMatch(/AAA College/); expect(r.body[0].theme.primary).toBe('#263AA8');
    const c = await request(app).get(`/api/colleges/${G.college.id}/canteens`); expect(c.body.map((x: any) => x.name).sort()).toEqual(['Cambridge Block Canteen', 'Oxford Block Canteen']);
  });
  it('Oxford menu has Masala Dosa, Cambridge does not; Cambridge has Curd Rice, Oxford does not', async () => {
    const ox = (await request(app).get(`/api/canteens/${G.oxford.id}/menu`)).body.items.map((i: any) => i.name);
    const cb = (await request(app).get(`/api/canteens/${G.cambridge.id}/menu`)).body.items.map((i: any) => i.name);
    expect(ox).toContain('Masala Dosa'); expect(ox).not.toContain('Curd Rice'); expect(cb).toContain('Curd Rice'); expect(cb).not.toContain('Masala Dosa');
    expect(ox).toHaveLength(12); expect(cb).toHaveLength(10);
  });
  it('searches menu', async () => {
    const r = await request(app).get(`/api/canteens/${G.oxford.id}/menu?search=dosa`); expect(r.body.items.map((i: any) => i.name).sort()).toEqual(['Masala Dosa', 'Onion Dosa', 'Plain Dosa']);
  });
});

describe('registration, approval and authentication', () => {
  const stu = (o: any = {}) => ({ accountType: 'STUDENT', fullName: 'New Student', email: 'new.student@aaacet.ac.in', phone: '9111111111', collegeId: G?.college?.id, departmentId: G?.dept?.id, registerNo: '22CSE100', yearOfStudy: 2, password: 'Passw0rd!', confirmPassword: 'Passw0rd!', ...o });
  it('student on the college domain is stored in DB, active, and hashed (no section required)', async () => {
    const r = await request(app).post('/api/auth/register').send(stu({ collegeId: G.college.id, departmentId: G.dept.id })); expect(r.status).toBe(201); expect(r.body.status).toBe('ACTIVE');
    const [u] = await db.select().from(schema.users).where(eq(schema.users.email, 'new.student@aaacet.ac.in'));
    expect(u.registerNo).toBe('22CSE100'); expect(u.passwordHash).toMatch(/^\$argon2/); expect(u.passwordHash).not.toContain('Passw0rd');
    const l = await request(app).post('/api/auth/login').send({ email: 'new.student@aaacet.ac.in', password: 'Passw0rd!' }); expect(l.status).toBe(200); expect(l.body.roles).toEqual(['STUDENT']);
    expect(l.body.passwordHash).toBeUndefined();
  });
  it('rejects duplicate email / register number', async () => {
    const r = await request(app).post('/api/auth/register').send(stu({ collegeId: G.college.id, departmentId: G.dept.id })); expect(r.status).toBe(409);
    const r2 = await request(app).post('/api/auth/register').send(stu({ collegeId: G.college.id, departmentId: G.dept.id, email: 'other@aaacet.ac.in' })); expect(r2.status).toBe(409);
  });
  it('rejects wrong domain (including old aaa.edu.in), weak password, mismatched confirm', async () => {
    const base = stu({ collegeId: G.college.id, departmentId: G.dept.id, registerNo: 'X1' });
    expect((await request(app).post('/api/auth/register').send({ ...base, email: 'a@gmail.com' })).status).toBe(400);
    expect((await request(app).post('/api/auth/register').send({ ...base, email: 'student@aaa.edu.in' })).status).toBe(400);
    expect((await request(app).post('/api/auth/register').send({ ...base, email: 'b@aaacet.ac.in', password: 'short', confirmPassword: 'short' })).status).toBe(400);
    expect((await request(app).post('/api/auth/register').send({ ...base, email: 'c@aaacet.ac.in', confirmPassword: 'Different1' })).status).toBe(400);
  });
  it('cannot self-register as admin, operational staff, or any unlisted role', async () => {
    for (const accountType of ['COLLEGE_ADMIN', 'SUPER_ADMIN', 'ADMIN', 'FOOD_COUNTER', 'CANTEEN_OPERATIONS', 'KITCHEN', 'COLLECTION', 'GUEST']) {
      const r = await request(app).post('/api/auth/register').send({ ...stu({ collegeId: G.college.id, departmentId: G.dept.id, email: `${accountType}@aaacet.ac.in` }), accountType }); expect(r.status).toBe(400);
    }
  });
  it('faculty registration activates immediately without OTP or admin approval and allows immediate login', async () => {
    const reg = await request(app).post('/api/auth/register').send({ accountType: 'FACULTY', fullName: 'New Faculty', email: 'new.faculty@aaacet.ac.in', phone: '9222222222', collegeId: G.college.id, departmentId: G.dept.id, password: 'Passw0rd!', confirmPassword: 'Passw0rd!' });
    expect(reg.status).toBe(201); expect(reg.body.status).toBe('ACTIVE'); expect(reg.body.requiresOtpVerification).toBeUndefined();
    const facLogin = await request(app).post('/api/auth/login').send({ email: 'new.faculty@aaacet.ac.in', password: 'Passw0rd!' });
    expect(facLogin.status).toBe(200); expect(facLogin.body.roles).toEqual(['TEACHER']);
  });
  it('only an admin can create Canteen Operations Staff or Food Counter Staff; permissions and canteen isolation are enforced', async () => {
    const st = await login('student@aaacet.ac.in');
    expect((await st.post('/api/admin/users').send({ fullName: 'Hack Ops', email: 'hack@aaacet.ac.in', password: 'Passw0rd!', role: 'CANTEEN_OPERATIONS', canteenId: G.oxford.id })).status).toBe(403);
    const adm = await login('admin@aaacet.ac.in');
    const opsCreate = await adm.post('/api/admin/users').send({ fullName: 'New Ops', email: 'new.ops@aaacet.ac.in', phone: '9222222224', password: 'Passw0rd!', role: 'CANTEEN_OPERATIONS', canteenId: G.oxford.id });
    expect(opsCreate.status).toBe(201); expect(opsCreate.body.roles).toEqual(['CANTEEN_OPERATIONS']);
    const ops = await login('new.ops@aaacet.ac.in', 'Passw0rd!');
    const me = await ops.get('/api/auth/me'); expect(me.body.roles).toEqual(['CANTEEN_OPERATIONS']);
    expect((await ops.get(`/api/canteens/${G.oxford.id}/orders`)).status).toBe(200);
    expect((await ops.get(`/api/canteens/${G.oxford.id}/collection/ready`)).status).toBe(200);
    expect((await ops.get(`/api/canteens/${G.cambridge.id}/orders`)).status).toBe(403);
    const staffCreate = await adm.post('/api/admin/users').send({ fullName: 'New Cashier', email: 'new.cashier@aaacet.ac.in', phone: '9222222223', password: 'Passw0rd!', role: 'FOOD_COUNTER', canteenId: G.oxford.id });
    expect(staffCreate.status).toBe(201); expect(staffCreate.body.roles).toEqual(['FOOD_COUNTER']);
    const c = await login('new.cashier@aaacet.ac.in', 'Passw0rd!');
    expect((await c.get(`/api/canteens/${G.oxford.id}/food`)).status).toBe(200);
    expect((await c.get(`/api/canteens/${G.cambridge.id}/food`)).status).toBe(403);
  });
  it('deactivation blocks an existing session immediately', async () => {
    const c = await login('new.cashier@aaacet.ac.in', 'Passw0rd!'); const [u] = await db.select().from(schema.users).where(eq(schema.users.email, 'new.cashier@aaacet.ac.in'));
    const adm = await login('admin@aaacet.ac.in'); await adm.post(`/api/admin/users/${u.id}/deactivate`).send({});
    expect((await c.get('/api/auth/me')).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ email: 'new.cashier@aaacet.ac.in', password: 'Passw0rd!' })).status).toBe(403);
  });
  it('rejects bad credentials with a generic message; logout clears session', async () => {
    const r = await request(app).post('/api/auth/login').send({ email: 'student@aaacet.ac.in', password: 'wrong' }); expect(r.status).toBe(401);
    const a = await login('student@aaacet.ac.in'); expect((await a.post('/api/auth/logout')).status).toBe(200); expect((await a.get('/api/auth/me')).status).toBe(401);
  });
});

describe('role-based access control (backend enforced)', () => {
  it('student cannot manage menu, stock, kitchen or admin APIs', async () => {
    const s = await login('student@aaacet.ac.in'); const f = await food(G.oxford.id, 'Idli');
    expect((await s.post(`/api/canteens/${G.oxford.id}/food`).send({ name: 'Hack', price: 1 })).status).toBe(403);
    expect((await s.put(`/api/food/${f.id}`).send({ price: 1 })).status).toBe(403);
    expect((await s.post(`/api/canteens/${G.oxford.id}/stock`).send({ foodItemId: f.id, received: 5 })).status).toBe(403);
    expect((await s.get('/api/admin/users')).status).toBe(403); expect((await s.get('/api/super/colleges')).status).toBe(403);
  });
  it('kitchen staff can see orders but cannot edit menu or stock or collect', async () => {
    const k = await login('kitchen.oxford@aaacet.ac.in'); const f = await food(G.oxford.id, 'Idli');
    expect((await k.get(`/api/canteens/${G.oxford.id}/orders`)).status).toBe(200);
    expect((await k.put(`/api/food/${f.id}`).send({ price: 1 })).status).toBe(403);
    expect((await k.post(`/api/canteens/${G.oxford.id}/stock`).send({ foodItemId: f.id, received: 5 })).status).toBe(403);
    expect((await k.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: 'ABCDEF' })).status).toBe(403);
  });
  it('Oxford counter cannot touch Cambridge items (tenant isolation)', async () => {
    const c = await login('counter.oxford@aaacet.ac.in'); const f = await food(G.cambridge.id, 'Curd Rice');
    expect((await c.put(`/api/food/${f.id}`).send({ price: 1 })).status).toBe(403);
    expect((await c.post(`/api/canteens/${G.cambridge.id}/stock`).send({ foodItemId: f.id, received: 5 })).status).toBe(403);
    expect((await c.post(`/api/canteens/${G.oxford.id}/stock`).send({ foodItemId: f.id, received: 5 })).status).toBe(404); // item not in this canteen
  });
});

describe('menu management → customer menu', () => {
  let itemId = '';
  const names = async (canteenId: string) => (await request(app).get(`/api/canteens/${canteenId}/menu`)).body.items.map((i: any) => i.name);
  it('new item is hidden until published; then shows in Oxford only', async () => {
    const c = await login('counter.oxford@aaacet.ac.in');
    const cat = (await request(app).get(`/api/colleges/${G.college.id}/categories`)).body.find((x: any) => x.name === 'Snacks');
    const add = await c.post(`/api/canteens/${G.oxford.id}/food`).send({ name: 'Bonda', description: 'Test', price: 25.5, categoryId: cat.id, initialQty: 20 });
    expect(add.status).toBe(201); itemId = add.body.id; expect(add.body.availableQty).toBe(20); expect(add.body.isPublished).toBe(false);
    expect(await names(G.oxford.id)).not.toContain('Bonda');
    expect((await c.post(`/api/food/${itemId}/publish`).send({})).status).toBe(200);
    expect(await names(G.oxford.id)).toContain('Bonda'); expect(await names(G.cambridge.id)).not.toContain('Bonda');
  });
  it('rejects duplicate name, bad price, foreign category', async () => {
    const c = await login('counter.oxford@aaacet.ac.in');
    expect((await c.post(`/api/canteens/${G.oxford.id}/food`).send({ name: 'Bonda', price: 10 })).status).toBe(400);
    expect((await c.post(`/api/canteens/${G.oxford.id}/food`).send({ name: 'Free', price: -5 })).status).toBe(400);
    expect((await c.post(`/api/canteens/${G.oxford.id}/food`).send({ name: 'X1', price: 5, categoryId: '00000000-0000-4000-8000-000000000000' })).status).toBe(400);
  });
  it('edit price, sold-out and unpublish are reflected for customers', async () => {
    const c = await login('counter.oxford@aaacet.ac.in');
    expect((await c.put(`/api/food/${itemId}`).send({ price: 30 })).body.price).toBe('30.00');
    await c.post(`/api/food/${itemId}/sold-out`).send({ soldOut: true });
    const item = (await request(app).get(`/api/canteens/${G.oxford.id}/menu`)).body.items.find((i: any) => i.name === 'Bonda'); expect(item.available).toBe(false); expect(item.price).toBe('30.00');
    await c.post(`/api/food/${itemId}/unpublish`).send({}); expect(await names(G.oxford.id)).not.toContain('Bonda');
  });
  it('image upload accepts images only', async () => {
    const c = await login('counter.oxford@aaacet.ac.in');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const ok = await c.post(`/api/canteens/${G.oxford.id}/uploads`).attach('image', png, { filename: 'a.png', contentType: 'image/png' }); expect(ok.status).toBe(201); expect(ok.body.url).toMatch(/^\/uploads\/.+\.png$/);
    const bad = await c.post(`/api/canteens/${G.oxford.id}/uploads`).attach('image', Buffer.from('<svg/>'), { filename: 'a.svg', contentType: 'image/svg+xml' }); expect(bad.status).toBeGreaterThanOrEqual(400);
    expect((await (await login('student@aaacet.ac.in')).post(`/api/canteens/${G.oxford.id}/uploads`).attach('image', png, { filename: 'a.png', contentType: 'image/png' })).status).toBe(403);
  });
});
