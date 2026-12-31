import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { and, desc, eq } from 'drizzle-orm';
import { db, pool, schema } from '../src/db/index.js';
import { resetDatabase, runSeed } from '../src/seed.js';
import {
  isPastEffectiveClosingTime,
  isValidDateStr,
  localDateInTz,
  localPartsInTz,
  orderCollectionDate,
  zonedDateTimeToUtc,
} from '../src/services/hours.js';
import { app, login, ids, food } from './helpers.js';

let G: Awaited<ReturnType<typeof ids>>;

const withFakeDate = async <T>(iso: string, fn: () => Promise<T>): Promise<T> => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
  try {
    return await fn();
  } finally {
    vi.useRealTimers();
  }
};

const setFakeDate = (iso: string) => {
  vi.setSystemTime(new Date(iso));
};

async function ensureMenuForDate(canteenId: string, menuDate: string) {
  await db
    .insert(schema.dailyMenus)
    .values({ canteenId, menuDate, isPublished: true, publishedAt: new Date() })
    .onConflictDoUpdate({
      target: [schema.dailyMenus.canteenId, schema.dailyMenus.menuDate],
      set: { isPublished: true, publishedAt: new Date() },
    });
  const [menu] = await db
    .select()
    .from(schema.dailyMenus)
    .where(and(eq(schema.dailyMenus.canteenId, canteenId), eq(schema.dailyMenus.menuDate, menuDate)));
  const f = await food(canteenId, 'Plain Dosa');
  await db
    .update(schema.foodItems)
    .set({ availableQty: 50, isPublished: true, isSoldOut: false })
    .where(eq(schema.foodItems.id, f.id));
  await db
    .insert(schema.dailyMenuItems)
    .values({ dailyMenuId: menu.id, foodItemId: f.id, quantity: 50 })
    .onConflictDoUpdate({
      target: [schema.dailyMenuItems.dailyMenuId, schema.dailyMenuItems.foodItemId],
      set: { quantity: 50 },
    });
  return f;
}

async function placeReadyPaidOrder(opts: { pickupTime?: string } = {}) {
  const menuDate = localDateInTz(new Date());
  const f = await ensureMenuForDate(G.oxford.id, menuDate);
  const student = await login('student@aaacet.ac.in');
  const res = await student.post('/api/orders').send({
    canteenId: G.oxford.id,
    items: [{ foodItemId: f.id, quantity: 1 }],
    paymentMethod: 'CASH',
    ...(opts.pickupTime ? { pickupTime: opts.pickupTime } : {}),
  });
  expect(res.status).toBe(201);
  const order = res.body;

  const counter = await login('counter.oxford@aaacet.ac.in');
  const kitchen = await login('kitchen.oxford@aaacet.ac.in');
  expect((await counter.post(`/api/orders/${order.id}/payment`).send({ status: 'PAID' })).status).toBe(200);
  for (const s of ['ACCEPTED', 'PREPARING', 'READY']) {
    expect((await kitchen.post(`/api/orders/${order.id}/status`).send({ status: s })).status).toBe(200);
  }
  return { order, student, counter };
}

beforeAll(async () => {
  await resetDatabase();
  await runSeed();
  G = await ids();
});

afterEach(async () => {
  vi.useRealTimers();
  await db.delete(schema.canteenDailyHours);
  await db.delete(schema.loginAttempts);
  await db
    .update(schema.canteens)
    .set({ regularOpeningTime: '08:30', regularClosingTime: '17:00', isOpen: true })
    .where(eq(schema.canteens.collegeId, G.college.id));
});

afterAll(async () => {
  await pool.end();
});

describe('Task 8 Section 3: Asia/Kolkata timezone helpers', () => {
  it('converts UTC instants to Asia/Kolkata dates and times across midnight boundaries', () => {
    expect(localPartsInTz(new Date('2026-12-30T18:29:59.000Z'))).toMatchObject({
      date: '2026-12-30',
      time: '23:59',
    });
    expect(localPartsInTz(new Date('2026-12-30T18:30:00.000Z'))).toMatchObject({
      date: '2026-12-31',
      time: '00:00',
    });
    // UTC is still 2026-12-30, while Asia/Kolkata is already 2026-12-31 01:30
    expect(localDateInTz(new Date('2026-12-30T20:00:00.000Z'))).toBe('2026-12-31');
  });

  it('converts Asia/Kolkata wall-clock times into exact UTC closing timestamps', () => {
    expect(zonedDateTimeToUtc('2026-12-30', '17:00').toISOString()).toBe('2026-12-30T11:30:00.000Z');
    expect(zonedDateTimeToUtc('2026-12-30', '23:59').toISOString()).toBe('2026-12-30T18:29:00.000Z');
    const closingAt = zonedDateTimeToUtc('2026-12-30', '17:00');
    expect(isPastEffectiveClosingTime(closingAt, new Date('2026-12-30T11:29:59.999Z'))).toBe(false);
    expect(isPastEffectiveClosingTime(closingAt, new Date('2026-12-30T11:30:00.000Z'))).toBe(true);
    expect(isPastEffectiveClosingTime(closingAt, new Date('2026-12-30T11:30:00.001Z'))).toBe(true);
  });

  it('validates calendar dates and picks pickupTime date in Asia/Kolkata when present', () => {
    expect(isValidDateStr('2026-12-30')).toBe(true);
    expect(isValidDateStr('2026-02-31')).toBe(false);
    expect(isValidDateStr('2026-13-01')).toBe(false);
    expect(isValidDateStr('not-a-date')).toBe(false);

    expect(orderCollectionDate({ queueDate: '2026-12-30', pickupTime: null })).toBe('2026-12-30');
    expect(orderCollectionDate({ queueDate: '2026-12-30', pickupTime: new Date('2026-12-30T19:00:00.000Z') })).toBe('2026-12-31');
  });
});

describe('Task 8 Section 3: regular hours & permissions', () => {
  it('exposes default regular opening/closing schedule when no daily override exists', async () => {
    const counter = await login('counter.oxford@aaacet.ac.in');
    const admin = await login('admin@aaacet.ac.in');

    const canteensRes = await admin.get('/api/admin/canteens');
    expect(canteensRes.status).toBe(200);
    const oxford = canteensRes.body.find((c: any) => c.id === G.oxford.id);
    expect(oxford.regularOpeningTime).toBe('08:30');
    expect(oxford.regularClosingTime).toBe('17:00');

    const hoursRes = await counter.get(`/api/canteens/${G.oxford.id}/daily-hours?date=2026-12-30`);
    expect(hoursRes.status).toBe(200);
    expect(hoursRes.body).toMatchObject({
      canteenId: G.oxford.id,
      scheduleDate: '2026-12-30',
      timezone: 'Asia/Kolkata',
      regularOpeningTime: '08:30',
      regularClosingTime: '17:00',
      openingTime: '08:30',
      closingTime: '17:00',
      effectiveOpeningAt: '2026-12-30T03:00:00.000Z',
      effectiveClosingAt: '2026-12-30T11:30:00.000Z',
      isOverride: false,
      updatedById: null,
      updatedAt: null,
    });
  });

  it('allows College Admin and Super Admin to configure regular opening/closing times and rejects invalid values', async () => {
    const admin = await login('admin@aaacet.ac.in');
    const superAdmin = await login('superadmin@aaacanteen.local');
    const counter = await login('counter.oxford@aaacet.ac.in');

    // College Admin updates regular hours
    const upd1 = await admin.put(`/api/admin/canteens/${G.oxford.id}`).send({
      regularOpeningTime: '08:00',
      regularClosingTime: '18:30',
    });
    expect(upd1.status).toBe(200);
    expect(upd1.body.regularOpeningTime).toBe('08:00');
    expect(upd1.body.regularClosingTime).toBe('18:30');

    // Super Admin creates a canteen with configured regular hours
    const created = await superAdmin.post('/api/admin/canteens').send({
      collegeId: G.college.id,
      name: 'Library Kiosk',
      regularOpeningTime: '09:00',
      regularClosingTime: '20:00',
    });
    expect(created.status).toBe(201);
    expect(created.body.regularOpeningTime).toBe('09:00');
    expect(created.body.regularClosingTime).toBe('20:00');

    // Rejects invalid time formats and closing <= opening
    expect((await admin.put(`/api/admin/canteens/${G.oxford.id}`).send({ regularClosingTime: '25:00' })).status).toBe(400);
    expect((await admin.put(`/api/admin/canteens/${G.oxford.id}`).send({ regularOpeningTime: '19:00' })).status).toBe(400);
    expect((await admin.put(`/api/admin/canteens/${G.oxford.id}`).send({ regularOpeningTime: '12:00', regularClosingTime: '12:00' })).status).toBe(400);

    // FOOD_COUNTER cannot modify admin regular hours
    expect((await counter.put(`/api/admin/canteens/${G.oxford.id}`).send({ regularClosingTime: '19:00' })).status).toBe(403);

    // Cleanup extra canteen
    await db.delete(schema.canteens).where(eq(schema.canteens.id, created.body.id));
  });

  it('restricts daily closing-time updates strictly to FOOD_COUNTER staff of that canteen and writes audit logs', async () => {
    const today = localDateInTz(new Date());
    const oxfordCounter = await login('counter.oxford@aaacet.ac.in');
    const cambridgeCounter = await login('counter.cambridge@aaacet.ac.in');
    const ops = await login('ops.oxford@aaacet.ac.in');
    const kitchen = await login('kitchen.oxford@aaacet.ac.in');
    const collector = await login('collect.oxford@aaacet.ac.in');
    const admin = await login('admin@aaacet.ac.in');
    const superAdmin = await login('superadmin@aaacanteen.local');
    const student = await login('student@aaacet.ac.in');

    // All non-FOOD_COUNTER roles and cross-canteen FOOD_COUNTER must be denied
    for (const agent of [ops, kitchen, collector, admin, superAdmin, student, cambridgeCounter]) {
      const r = await agent
        .put(`/api/canteens/${G.oxford.id}/daily-hours`)
        .send({ date: today, closingTime: '15:00' });
      expect(r.status).toBe(403);
    }

    // Oxford FOOD_COUNTER succeeds with early close (date omitted -> defaults to today IST)
    const early = await oxfordCounter
      .put(`/api/canteens/${G.oxford.id}/daily-hours`)
      .send({ closingTime: '15:00' });
    expect(early.status).toBe(200);
    expect(early.body.scheduleDate).toBe(today);
    expect(early.body.isOverride).toBe(true);
    expect(early.body.closingTime).toBe('15:00');
    expect(early.body.updatedById).toBeTruthy();
    expect(early.body.updatedAt).toBeTruthy();

    // Oxford FOOD_COUNTER extends beyond regular closing time
    const extended = await oxfordCounter
      .put(`/api/canteens/${G.oxford.id}/daily-hours`)
      .send({ date: today, closingTime: '19:45' });
    expect(extended.status).toBe(200);
    expect(extended.body.scheduleDate).toBe(today);
    expect(extended.body.closingTime).toBe('19:45');
    expect(extended.body.effectiveClosingAt).toBe(zonedDateTimeToUtc(today, '19:45').toISOString());

    // Rejects closingTime <= openingTime and invalid date/time strings
    expect((await oxfordCounter.put(`/api/canteens/${G.oxford.id}/daily-hours`).send({ date: today, closingTime: '08:30' })).status).toBe(400);
    expect((await oxfordCounter.put(`/api/canteens/${G.oxford.id}/daily-hours`).send({ date: '2026-02-31', closingTime: '16:00' })).status).toBe(400);
    expect((await oxfordCounter.put(`/api/canteens/${G.oxford.id}/daily-hours`).send({ date: today, closingTime: '99:00' })).status).toBe(400);

    // Verify audit logs capture both changes with updater and previous/new times
    const logs = await db
      .select()
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.action, 'CANTEEN_DAILY_HOURS_UPDATED'))
      .orderBy(desc(schema.auditLogs.createdAt));
    expect(logs.length).toBeGreaterThanOrEqual(2);
    expect(logs[0].meta).toMatchObject({
      canteenId: G.oxford.id,
      scheduleDate: today,
      previousClosingTime: '15:00',
      effectivePreviousClosingTime: '15:00',
      closingTime: '19:45',
      isEarlyClosing: false,
      isExtended: true,
      timezone: 'Asia/Kolkata',
    });
    expect(logs[1].meta).toMatchObject({
      canteenId: G.oxford.id,
      scheduleDate: today,
      previousClosingTime: null,
      effectivePreviousClosingTime: '17:00',
      closingTime: '15:00',
      isEarlyClosing: true,
      isExtended: false,
      timezone: 'Asia/Kolkata',
    });
  });

  it('rejects past and future dates on PUT /daily-hours with 400 INVALID_SCHEDULE_DATE while keeping GET flexible', async () => {
    const oxfordCounter = await login('counter.oxford@aaacet.ac.in');
    const shiftDate = (base: string, days: number) => {
      const [y, m, d] = base.split('-').map(Number);
      return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
    };
    const today = localDateInTz(new Date());
    const yesterday = shiftDate(today, -1);
    const tomorrow = shiftDate(today, 1);

    const pastRes = await oxfordCounter
      .put(`/api/canteens/${G.oxford.id}/daily-hours`)
      .send({ date: yesterday, closingTime: '15:00' });
    expect(pastRes.status).toBe(400);
    expect(pastRes.body.code).toBe('INVALID_SCHEDULE_DATE');

    const futureRes = await oxfordCounter
      .put(`/api/canteens/${G.oxford.id}/daily-hours`)
      .send({ date: tomorrow, closingTime: '18:00' });
    expect(futureRes.status).toBe(400);
    expect(futureRes.body.code).toBe('INVALID_SCHEDULE_DATE');

    const rows = await db.select().from(schema.canteenDailyHours);
    expect(rows).toHaveLength(0);

    // GET continues to support querying past/future dates
    const getPast = await oxfordCounter.get(`/api/canteens/${G.oxford.id}/daily-hours?date=${yesterday}`);
    expect(getPast.status).toBe(200);
    expect(getPast.body.scheduleDate).toBe(yesterday);
    const getFuture = await oxfordCounter.get(`/api/canteens/${G.oxford.id}/daily-hours?date=${tomorrow}`);
    expect(getFuture.status).toBe(200);
    expect(getFuture.body.scheduleDate).toBe(tomorrow);
  });

  it('enforces today-only rule strictly using Asia/Kolkata across UTC/IST midnight boundary', async () => {
    await withFakeDate('2026-12-30T18:29:30.000Z', async () => {
      // 2026-12-30 23:59:30 IST
      const oxfordCounter = await login('counter.oxford@aaacet.ac.in');

      const dec30Ok = await oxfordCounter
        .put(`/api/canteens/${G.oxford.id}/daily-hours`)
        .send({ date: '2026-12-30', closingTime: '23:59' });
      expect(dec30Ok.status).toBe(200);
      expect(dec30Ok.body.scheduleDate).toBe('2026-12-30');

      const dec31Early = await oxfordCounter
        .put(`/api/canteens/${G.oxford.id}/daily-hours`)
        .send({ date: '2026-12-31', closingTime: '18:00' });
      expect(dec31Early.status).toBe(400);
      expect(dec31Early.body.code).toBe('INVALID_SCHEDULE_DATE');

      // Advance 30s to 2026-12-31 00:00:00 IST (still 2026-12-30 in UTC!)
      setFakeDate('2026-12-30T18:30:00.000Z');

      const dec30Rejected = await oxfordCounter
        .put(`/api/canteens/${G.oxford.id}/daily-hours`)
        .send({ date: '2026-12-30', closingTime: '20:00' });
      expect(dec30Rejected.status).toBe(400);
      expect(dec30Rejected.body.code).toBe('INVALID_SCHEDULE_DATE');

      const dec31Ok = await oxfordCounter
        .put(`/api/canteens/${G.oxford.id}/daily-hours`)
        .send({ date: '2026-12-31', closingTime: '18:00' });
      expect(dec31Ok.status).toBe(200);
      expect(dec31Ok.body.scheduleDate).toBe('2026-12-31');

      // Omitting date at 00:00:00 IST defaults to 2026-12-31, not UTC 2026-12-30
      const omittedRes = await oxfordCounter
        .put(`/api/canteens/${G.oxford.id}/daily-hours`)
        .send({ closingTime: '19:00' });
      expect(omittedRes.status).toBe(200);
      expect(omittedRes.body.scheduleDate).toBe('2026-12-31');
      expect(omittedRes.body.closingTime).toBe('19:00');
    });
  });
});

describe('Task 8 Section 3: live QR expiry, early closing, extension, TTL & boundaries', () => {
  it('immediately expires active QRs on early close, revives them on same-day extension, and enforces WRONG_CANTEEN isolation', async () => {
    await withFakeDate('2026-12-30T05:30:00.000Z', async () => {
      // 11:00 IST on 2026-12-30
      const collector = await login('collect.oxford@aaacet.ac.in');
      const camCollector = await login('collect.cambridge@aaacet.ac.in');
      const { order, student, counter } = await placeReadyPaidOrder();
      const rawToken: string = order.tokenCode;

      // Active before closing
      const okBefore = await collector.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: rawToken });
      expect(okBefore.status).toBe(200);
      expect(okBefore.body.valid).toBe(true);

      // Early close to 10:30 IST -> immediately invalidates active QR
      const earlyRes = await counter.put(`/api/canteens/${G.oxford.id}/daily-hours`).send({ closingTime: '10:30' });
      expect(earlyRes.status).toBe(200);

      const wrong = await camCollector.post(`/api/canteens/${G.cambridge.id}/collection/verify`).send({ token: rawToken });
      expect(wrong.status).toBe(422);
      expect(wrong.body.result).toBe('WRONG_CANTEEN');

      const verClosed = await collector.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: rawToken });
      expect(verClosed.status).toBe(422);
      expect(verClosed.body.result).toBe('EXPIRED');
      expect(verClosed.body.reason).toBe('CLOSING_TIME_PASSED');
      expect(verClosed.body.closingTime).toBe('10:30');

      const confClosed = await collector.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: rawToken });
      expect(confClosed.status).toBe(422);
      expect(confClosed.body.result).toBe('EXPIRED');
      expect(confClosed.body.reason).toBe('CLOSING_TIME_PASSED');
      expect(confClosed.body.collected).toBe(false);

      // Order view hides QR while past closing time, while DB keeps tokenCipher intact for possible extension
      const viewClosed = await student.get(`/api/orders/${order.id}`);
      expect(viewClosed.status).toBe(200);
      expect(viewClosed.body.tokenCode).toBeUndefined();
      expect(viewClosed.body.qr).toBeUndefined();
      expect(viewClosed.body.isCollectionClosed).toBe(true);

      const [tokDuringClose] = await db
        .select()
        .from(schema.collectionTokens)
        .where(eq(schema.collectionTokens.orderId, order.id));
      expect(tokDuringClose.status).toBe('ACTIVE');
      expect(tokDuringClose.tokenCipher).toBeTruthy();

      // Extend closing time to 19:30 IST -> active QR works immediately even past regular 17:00 IST
      const extRes = await counter.put(`/api/canteens/${G.oxford.id}/daily-hours`).send({ closingTime: '19:30' });
      expect(extRes.status).toBe(200);

      setFakeDate('2026-12-30T13:00:00.000Z'); // 18:30 IST
      const viewExt = await student.get(`/api/orders/${order.id}`);
      expect(viewExt.status).toBe(200);
      expect(viewExt.body.tokenCode).toBe(rawToken);
      expect(viewExt.body.qr).toMatch(/^data:image\/png;base64,/);
      expect(viewExt.body.isCollectionClosed).toBe(false);

      const verExt = await collector.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: rawToken });
      expect(verExt.status).toBe(200);
      expect(verExt.body.valid).toBe(true);

      const confExt = await collector.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: rawToken });
      expect(confExt.status).toBe(200);
      expect(confExt.body.collected).toBe(true);

      const [tokAfter] = await db
        .select()
        .from(schema.collectionTokens)
        .where(eq(schema.collectionTokens.orderId, order.id));
      expect(tokAfter.status).toBe('COLLECTED');
      expect(tokAfter.tokenCipher).toBeNull();
    });
  });

  it('does not expire QR tokens during or after lunch window while still before effective closing time', async () => {
    await withFakeDate('2026-12-30T06:00:00.000Z', async () => {
      // Placed at 11:30 IST
      const collector = await login('collect.oxford@aaacet.ac.in');
      const { order } = await placeReadyPaidOrder();
      const rawToken: string = order.tokenCode;

      // During lunch window (13:00 IST)
      setFakeDate('2026-12-30T07:30:00.000Z');
      const duringLunch = await collector.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: rawToken });
      expect(duringLunch.status).toBe(200);
      expect(duringLunch.body.valid).toBe(true);

      // After lunch window (15:30 IST), still before 17:00 IST closing
      setFakeDate('2026-12-30T10:00:00.000Z');
      const afterLunch = await collector.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: rawToken });
      expect(afterLunch.status).toBe(200);
      expect(afterLunch.body.collected).toBe(true);
    });
  });

  it('preserves independent token TTL expiry even when daily closing time is extended later', async () => {
    await withFakeDate('2026-12-30T05:30:00.000Z', async () => {
      const collector = await login('collect.oxford@aaacet.ac.in');
      const { order, counter } = await placeReadyPaidOrder();
      const rawToken: string = order.tokenCode;

      // Extend closing time to 23:59 IST
      expect((await counter.put(`/api/canteens/${G.oxford.id}/daily-hours`).send({ closingTime: '23:59' })).status).toBe(200);

      // Force token TTL expired while canteen is still open
      await db
        .update(schema.collectionTokens)
        .set({ expiresAt: new Date('2026-12-30T05:29:00.000Z') })
        .where(eq(schema.collectionTokens.orderId, order.id));

      const ver = await collector.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: rawToken });
      expect(ver.status).toBe(422);
      expect(ver.body.result).toBe('EXPIRED');
      expect(ver.body.reason).toBe('TOKEN_TTL_EXPIRED');

      const conf = await collector.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: rawToken });
      expect(conf.status).toBe(422);
      expect(conf.body.result).toBe('EXPIRED');
      expect(conf.body.reason).toBe('TOKEN_TTL_EXPIRED');

      const [tok] = await db
        .select()
        .from(schema.collectionTokens)
        .where(eq(schema.collectionTokens.orderId, order.id));
      expect(tok.status).toBe('EXPIRED');
      expect(tok.tokenCipher).toBeNull();
    });
  });

  it('enforces Asia/Kolkata midnight boundary and uses pickupTime date for future prebook orders', async () => {
    await withFakeDate('2026-12-30T05:30:00.000Z', async () => {
      const collector = await login('collect.oxford@aaacet.ac.in');
      const { order: sameDayOrder, counter } = await placeReadyPaidOrder();
      const { order: nextDayPrebook } = await placeReadyPaidOrder({
        pickupTime: '2026-12-31T07:00:00.000Z', // 2026-12-31 12:30 IST
      });

      // Extend Dec 30 to 23:59 IST
      expect((await counter.put(`/api/canteens/${G.oxford.id}/daily-hours`).send({ date: '2026-12-30', closingTime: '23:59' })).status).toBe(200);

      // 2026-12-30 23:58:59 IST -> still valid
      setFakeDate('2026-12-30T18:28:59.000Z');
      expect((await collector.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: sameDayOrder.tokenCode })).status).toBe(200);

      // 2026-12-31 00:05:00 IST (still 2026-12-30 in UTC!) -> Dec 30 order is EXPIRED
      setFakeDate('2026-12-30T18:35:00.000Z');
      const midnightExp = await collector
        .post(`/api/canteens/${G.oxford.id}/collection/verify`)
        .send({ token: sameDayOrder.tokenCode });
      expect(midnightExp.status).toBe(422);
      expect(midnightExp.body.result).toBe('EXPIRED');
      expect(midnightExp.body.reason).toBe('CLOSING_TIME_PASSED');
      expect(midnightExp.body.scheduleDate).toBe('2026-12-30');

      // Next morning (2026-12-31 09:30 IST): Dec 30 order stays expired, while Dec 31 prebook is valid
      setFakeDate('2026-12-31T04:00:00.000Z');
      const prevDayStillExp = await collector
        .post(`/api/canteens/${G.oxford.id}/collection/confirm`)
        .send({ token: sameDayOrder.tokenCode });
      expect(prevDayStillExp.status).toBe(422);
      expect(prevDayStillExp.body.result).toBe('EXPIRED');

      const prebookOk = await collector
        .post(`/api/canteens/${G.oxford.id}/collection/verify`)
        .send({ token: nextDayPrebook.tokenCode });
      expect(prebookOk.status).toBe(200);
      expect(prebookOk.body.valid).toBe(true);
    });
  });

  it('handles concurrent collection confirmations atomically without allowing double collection or post-close pickup', async () => {
    await withFakeDate('2026-12-30T05:30:00.000Z', async () => {
      const collector = await login('collect.oxford@aaacet.ac.in');
      const { order, counter } = await placeReadyPaidOrder();
      const rawToken: string = order.tokenCode;

      // Exact closing boundary: 17:00:00 IST -> rejected atomically
      setFakeDate('2026-12-30T11:30:00.000Z');
      const atClose = await Promise.all(
        Array.from({ length: 4 }, () =>
          collector.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: rawToken }),
        ),
      );
      expect(atClose.every((r) => r.status === 422 && r.body.result === 'EXPIRED')).toBe(true);

      // Extend closing to 18:00 IST and race 5 concurrent confirmations -> exactly 1 SUCCESS, 4 ALREADY_COLLECTED
      expect((await counter.put(`/api/canteens/${G.oxford.id}/daily-hours`).send({ closingTime: '18:00' })).status).toBe(200);
      const raced = await Promise.all(
        Array.from({ length: 5 }, () =>
          collector.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: rawToken }),
        ),
      );
      expect(raced.filter((r) => r.status === 200 && r.body.result === 'SUCCESS')).toHaveLength(1);
      expect(raced.filter((r) => r.status === 422 && r.body.result === 'ALREADY_COLLECTED')).toHaveLength(4);
    });
  });
});
