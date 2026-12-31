import 'dotenv/config';
import argon2 from 'argon2';
import { and, eq, sql } from 'drizzle-orm';
import { db, pool, schema } from './db/index.js';
import { recordStockEntry } from './services/stock.js';
import { todayStr } from './lib/util.js';

const S = schema;
export const DEMO_PASSWORD = process.env.SEED_PASSWORD || 'Demo@1234';

const ROLE_NAMES: Record<string, string> = { SUPER_ADMIN: 'Super Admin', COLLEGE_ADMIN: 'College Admin', STUDENT: 'Student', TEACHER: 'Faculty', GUEST: 'Guest', FOOD_COUNTER: 'Food Counter Staff / Cashier', CANTEEN_OPERATIONS: 'Canteen Operations Staff', KITCHEN: 'Kitchen Staff', COLLECTION: 'Collection Staff' };

const OXFORD: [string, number, string, string, boolean?][] = [
  ['Plain Dosa', 30, 'South Indian', 'Crisp golden dosa with sambar and chutneys'], ['Masala Dosa', 40, 'South Indian', 'Crisp dosa filled with spiced potato masala'],
  ['Onion Dosa', 40, 'South Indian', 'Dosa topped with caramelised onions'], ['Chapati', 25, 'South Indian', 'Soft chapati (2 pcs) with kurma'],
  ['Poori', 35, 'South Indian', 'Puffed poori (2 pcs) with potato masala'], ['Pongal', 35, 'South Indian', 'Ghee pongal with sambar and chutney'],
  ['Idli', 30, 'South Indian', 'Steamed idli (2 pcs) with sambar and chutney'], ['Vada', 30, 'South Indian', 'Crispy medu vada (2 pcs)'],
  ['Tea', 10, 'Beverages', 'Hot South Indian tea'], ['Coffee', 15, 'Beverages', 'Filter coffee'],
  ['Fresh Juice', 30, 'Beverages', 'Seasonal fruit juice, freshly pressed'], ['Snacks', 20, 'Snacks', 'Evening snack of the day'],
];
const CAMBRIDGE: [string, number, string, string][] = [
  ['Sambar Rice', 50, 'Rice Varieties', 'Rice cooked with lentils and vegetables'], ['Curd Rice', 45, 'Rice Varieties', 'Cooling curd rice with pickle'],
  ['Lemon Rice', 45, 'Rice Varieties', 'Tangy lemon rice with peanuts'], ['Tomato Rice', 50, 'Rice Varieties', 'Spiced tomato rice'],
  ['Tamarind Rice', 45, 'Rice Varieties', 'Traditional puliyodharai'], ['Vegetable Rice', 55, 'Rice Varieties', 'Mixed vegetable rice'],
  ['Veg Meals', 70, 'Combos', 'Full meals: rice, sambar, rasam, kootu, curd, pickle'], ['Variety Rice', 60, 'Rice Varieties', "Chef's rice of the day"],
  ['Buttermilk', 15, 'Beverages', 'Spiced buttermilk'], ['Fresh Juice', 30, 'Beverages', 'Seasonal fruit juice, freshly pressed'],
];

export async function resetDatabase() {
  const t = await db.execute(sql`select tablename from pg_tables where schemaname='public' and tablename not like '\\_\\_%' and tablename not like 'drizzle%'`);
  const names = (t.rows as any[]).map((r) => `"${r.tablename}"`).join(',');
  await db.execute(sql.raw(`TRUNCATE ${names} RESTART IDENTITY CASCADE`));
}

export async function runSeed() {
  const hash = await argon2.hash(DEMO_PASSWORD);
  for (const [code, name] of Object.entries(ROLE_NAMES)) await db.insert(S.roles).values({ code: code as any, name }).onConflictDoUpdate({ target: S.roles.code, set: { name } });
  const role = async (c: string) => (await db.select().from(S.roles).where(eq(S.roles.code, c as any)))[0].id;

  const mkUser = async (v: Partial<typeof S.users.$inferInsert> & { email: string; fullName: string }, rc: string, perms?: Partial<typeof S.staffCanteenPermissions.$inferInsert>) => {
    const [u] = await db.insert(S.users).values({ passwordHash: hash, status: 'ACTIVE', approvedAt: new Date(), requestedRole: rc as any, ...v }).onConflictDoNothing().returning();
    if (!u) return (await db.select().from(S.users).where(eq(S.users.email, v.email)))[0];
    await db.insert(S.userRoles).values({ userId: u.id, roleId: await role(rc) });
    if (perms && v.assignedCanteenId) await db.insert(S.staffCanteenPermissions).values({ userId: u.id, canteenId: v.assignedCanteenId, ...perms });
    return u;
  };

  await mkUser({ email: 'superadmin@aaacanteen.local', fullName: 'Platform Super Admin', collegeId: null }, 'SUPER_ADMIN');

  let [college] = await db.select().from(S.colleges).where(eq(S.colleges.code, 'AAACET'));
  if (college) return { college, already: true };
  [college] = await db.insert(S.colleges).values({
    name: 'AAA College of Engineering and Technology',
    code: 'AAACET',
    emailDomain: 'aaacet.ac.in',
    logoUrl: '/assets/college/aaacet-logo.png',
    address: 'Kamarajar Educational Road, Amathur, Sivakasi – 626 005, Tamil Nadu.',
  }).returning();
  await db.insert(S.collegeThemes).values({ collegeId: college.id });
  const depts = [['Computer Science and Engineering', 'CSE'], ['Electronics and Communication', 'ECE'], ['Mechanical Engineering', 'MECH'], ['Information Technology', 'IT'], ['Civil Engineering', 'CIVIL']];
  const dRows = await db.insert(S.departments).values(depts.map(([name, code]) => ({ collegeId: college.id, name, code }))).returning();
  const cats = ['South Indian', 'Rice Varieties', 'Snacks', 'Beverages', 'Combos'];
  const cRows = await db.insert(S.foodCategories).values(cats.map((name, i) => ({ collegeId: college.id, name, sortOrder: i }))).returning();
  const cat = (n: string) => cRows.find((c) => c.name === n)!.id;
  const [oxford, cambridge] = await db.insert(S.canteens).values([
    { collegeId: college.id, name: 'Oxford Block Canteen', slug: 'oxford-block', location: 'Oxford Block, Ground Floor', description: 'Variety menu: dosa, idli, poori, tea and more' },
    { collegeId: college.id, name: 'Cambridge Block Canteen', slug: 'cambridge-block', location: 'Cambridge Block, Ground Floor', description: 'Rice menu: sambar rice, curd rice, meals and more' },
  ]).returning();

  const admin = await mkUser({ email: 'admin@aaacet.ac.in', fullName: 'College Admin', collegeId: college.id, employeeId: 'ADM001', designation: 'Administrator' }, 'COLLEGE_ADMIN');
  const counterPerms = { canBill: true, canManageMenu: true, canManageStock: true, canCollect: true, canKitchen: false };
  for (const [c, k] of [[oxford, 'oxford'], [cambridge, 'cambridge']] as const) {
    await mkUser({ email: `counter.${k}@aaacet.ac.in`, fullName: `${k} Counter`, collegeId: college.id, assignedCanteenId: c.id, employeeId: `FC-${k}`, designation: 'Cashier' }, 'FOOD_COUNTER', counterPerms);
    await mkUser({ email: `ops.${k}@aaacet.ac.in`, fullName: `${k} Operations`, collegeId: college.id, assignedCanteenId: c.id }, 'CANTEEN_OPERATIONS', { canKitchen: true, canCollect: true, canBill: false, canManageMenu: false, canManageStock: false });
    await mkUser({ email: `kitchen.${k}@aaacet.ac.in`, fullName: `${k} Kitchen`, collegeId: college.id, assignedCanteenId: c.id, employeeId: `KT-${k}`, designation: 'Cook' }, 'KITCHEN', { canKitchen: true, canBill: false, canManageMenu: false, canManageStock: false, canCollect: false });
    await mkUser({ email: `collect.${k}@aaacet.ac.in`, fullName: `${k} Collection`, collegeId: college.id, assignedCanteenId: c.id, employeeId: `CL-${k}`, designation: 'Collection' }, 'COLLECTION', { canCollect: true, canBill: false, canManageMenu: false, canManageStock: false, canKitchen: false });
  }
  await mkUser({ email: 'student@aaacet.ac.in', fullName: 'Demo Student', collegeId: college.id, departmentId: dRows[0].id, registerNo: '21CSE001', yearOfStudy: 3, phone: '9876543210' }, 'STUDENT');
  await mkUser({ email: 'teacher@aaacet.ac.in', fullName: 'Demo Faculty', collegeId: college.id, departmentId: dRows[0].id, designation: 'Assistant Professor', phone: '9876543211', emailVerifiedAt: new Date() }, 'TEACHER');

const FOOD_IMAGES: Record<string, string> = {
  'Plain Dosa': '/assets/food/plain-dosa.webp',
  'Masala Dosa': '/assets/food/masala-dosa.webp',
  'Onion Dosa': '/assets/food/onion-dosa.webp',
  'Chapati': '/assets/food/chapati.webp',
  'Poori': '/assets/food/poori.webp',
  'Pongal': '/assets/food/pongal.webp',
  'Idli': '/assets/food/idli.webp',
  'Vada': '/assets/food/vada.webp',
  'Tea': '/assets/food/tea.webp',
  'Coffee': '/assets/food/coffee.webp',
  'Fresh Juice': '/assets/food/fresh-juice.webp',
  'Snacks': '/assets/food/snacks.webp',
};

  const stockFor = async (canteenId: string, rows: [string, number, string, string][]) => {
    const today = todayStr();
    await db.insert(S.dailyMenus).values({
      canteenId, menuDate: today, isPublished: true, publishedAt: new Date(),
    }).onConflictDoUpdate({
      target: [S.dailyMenus.canteenId, S.dailyMenus.menuDate],
      set: { isPublished: true, publishedAt: new Date() },
    });
    const [menu] = await db.select().from(S.dailyMenus)
      .where(and(eq(S.dailyMenus.canteenId, canteenId), eq(S.dailyMenus.menuDate, today)));
    for (const [name, price, c, description] of rows) {
      const [f] = await db.insert(S.foodItems).values({ canteenId, name, price: price.toFixed(2), categoryId: cat(c), description, imageUrl: FOOD_IMAGES[name] ?? null, isPublished: true, lowStockThreshold: 5 }).returning();
      await db.transaction((tx) => recordStockEntry(tx, { canteenId, foodItemId: f.id, stockDate: today, received: 50, used: 0, wastage: 0, remarks: 'Seed opening stock', userId: admin.id }));
      await db.insert(S.dailyMenuItems).values({
        dailyMenuId: menu.id, foodItemId: f.id, quantity: 50,
      }).onConflictDoUpdate({
        target: [S.dailyMenuItems.dailyMenuId, S.dailyMenuItems.foodItemId],
        set: { quantity: 50 },
      });
    }
  };
  await stockFor(oxford.id, OXFORD as any); await stockFor(cambridge.id, CAMBRIDGE);
  return { college, oxford, cambridge, already: false };
}

if (process.argv[1]?.endsWith('seed.ts')) {
  if (process.argv.includes('--reset')) await resetDatabase();
  const r = await runSeed();
  console.log(r.already ? 'Already seeded.' : 'Seeded AAA College, 2 canteens, menus and demo accounts.');
  console.log(`Demo password for all seeded accounts: ${DEMO_PASSWORD}`);
  await pool.end();
}
