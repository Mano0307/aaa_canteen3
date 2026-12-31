import { and, eq } from 'drizzle-orm';
import { db, schema, type Tx } from '../db/index.js';
import { notFound } from '../lib/errors.js';

const { canteens, canteenDailyHours } = schema;

export const CANTEEN_TZ = 'Asia/Kolkata';
export const DEFAULT_REGULAR_OPENING_TIME = '08:30';
export const DEFAULT_REGULAR_CLOSING_TIME = '17:00';
export const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Returns true when `s` is a valid calendar date formatted as YYYY-MM-DD. */
export function isValidDateStr(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Extracts calendar date (YYYY-MM-DD) and 24-hour time (HH:MM) in the target timezone. */
export function localPartsInTz(d = new Date(), tz = CANTEEN_TZ): { date: string; time: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hour = get('hour');
  const minute = get('minute');
  return {
    date: `${year}-${month}-${day}`,
    time: `${hour}:${minute}`,
    hour: Number(hour),
    minute: Number(minute),
  };
}

/** Returns YYYY-MM-DD in Asia/Kolkata. */
export function localDateInTz(d = new Date(), tz = CANTEEN_TZ): string {
  return localPartsInTz(d, tz).date;
}

function tzOffsetMinutes(utcInstant: Date, tz = CANTEEN_TZ): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(utcInstant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - utcInstant.getTime()) / 60_000);
}

/** Converts a local YYYY-MM-DD + HH:MM wall-clock time in `tz` (default Asia/Kolkata) into a UTC Date. */
export function zonedDateTimeToUtc(dateStr: string, hhmm: string, tz = CANTEEN_TZ): Date {
  const [year, month, day] = dateStr.split('-').map(Number);
  const [hour, minute] = hhmm.split(':').map(Number);
  const naiveUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const off1 = tzOffsetMinutes(new Date(naiveUtcMs), tz);
  const candidate = new Date(naiveUtcMs - off1 * 60_000);
  const off2 = tzOffsetMinutes(candidate, tz);
  return new Date(naiveUtcMs - off2 * 60_000);
}

/** Returns the Asia/Kolkata schedule date that governs collection of an order. */
export function orderCollectionDate(order: { queueDate: string; pickupTime?: Date | null }): string {
  return order.pickupTime ? localDateInTz(order.pickupTime, CANTEEN_TZ) : order.queueDate;
}

export interface EffectiveDailyHours {
  canteenId: string;
  scheduleDate: string;
  timezone: string;
  regularOpeningTime: string;
  regularClosingTime: string;
  openingTime: string;
  closingTime: string;
  effectiveOpeningAt: Date;
  effectiveClosingAt: Date;
  isOverride: boolean;
  isClosedNow: boolean;
  updatedById: string | null;
  updatedAt: Date | null;
}

/** Computes effective opening/closing instants from regular hours and an optional daily override row. */
export function buildEffectiveDailyHours(
  canteen: { id: string; regularOpeningTime: string; regularClosingTime: string },
  daily: typeof canteenDailyHours.$inferSelect | null | undefined,
  scheduleDate: string,
  now = new Date(),
): EffectiveDailyHours {
  const openingTime = daily?.openingTime ?? canteen.regularOpeningTime;
  const closingTime = daily?.closingTime ?? canteen.regularClosingTime;
  const effectiveOpeningAt = zonedDateTimeToUtc(scheduleDate, openingTime, CANTEEN_TZ);
  const effectiveClosingAt = zonedDateTimeToUtc(scheduleDate, closingTime, CANTEEN_TZ);
  return {
    canteenId: canteen.id,
    scheduleDate,
    timezone: CANTEEN_TZ,
    regularOpeningTime: canteen.regularOpeningTime,
    regularClosingTime: canteen.regularClosingTime,
    openingTime,
    closingTime,
    effectiveOpeningAt,
    effectiveClosingAt,
    isOverride: Boolean(daily),
    isClosedNow: now.getTime() >= effectiveClosingAt.getTime(),
    updatedById: daily?.updatedById ?? null,
    updatedAt: daily?.updatedAt ?? null,
  };
}

/**
 * Resolves a canteen's effective hours for a specific Asia/Kolkata date.
 * Pass `lockShare: true` inside a transaction to serialize against concurrent closing-time updates
 * (which acquire FOR UPDATE on the canteen row before upserting `canteen_daily_hours`).
 */
export async function resolveEffectiveDailyHours(
  dbOrTx: typeof db | Tx,
  canteenId: string,
  scheduleDate: string,
  opts: { lockShare?: boolean; now?: Date } = {},
): Promise<EffectiveDailyHours> {
  const canteenQuery = dbOrTx
    .select({
      id: canteens.id,
      regularOpeningTime: canteens.regularOpeningTime,
      regularClosingTime: canteens.regularClosingTime,
    })
    .from(canteens)
    .where(eq(canteens.id, canteenId));
  const [canteen] = opts.lockShare ? await canteenQuery.for('share') : await canteenQuery;
  if (!canteen) throw notFound('Canteen not found');

  const dailyQuery = dbOrTx
    .select()
    .from(canteenDailyHours)
    .where(and(eq(canteenDailyHours.canteenId, canteenId), eq(canteenDailyHours.scheduleDate, scheduleDate)));
  const [daily] = opts.lockShare ? await dailyQuery.for('share') : await dailyQuery;

  return buildEffectiveDailyHours(canteen, daily, scheduleDate, opts.now ?? new Date());
}

/** Returns true when `now` is at or after the effective closing timestamp. */
export function isPastEffectiveClosingTime(effectiveClosingAt: Date, now = new Date()): boolean {
  return now.getTime() >= effectiveClosingAt.getTime();
}
