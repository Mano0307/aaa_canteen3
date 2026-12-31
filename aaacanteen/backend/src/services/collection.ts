import crypto from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db, schema, type Tx } from '../db/index.js';
import { HttpError } from '../lib/errors.js';
import { isPastEffectiveClosingTime, orderCollectionDate, resolveEffectiveDailyHours } from './hours.js';

const { collectionTokens, orders, payments, collectionLogs, stationOrders, loginAttempts } = schema;
type Result = (typeof schema.collectionResult.enumValues)[number];

export const normaliseToken = (raw: string) => raw.trim().toUpperCase().replace(/^AAAC:/, '');

/** Legacy unkeyed SHA-256 fingerprint retained for pre-0009 backfill compatibility and active 32-char token lookup. */
export const tokenFingerprint = (input: string) =>
  `SHA256:${crypto.createHash('sha256').update(normaliseToken(input), 'utf8').digest('hex')}`;

export const collectionAttemptKey = (staffId: string, canteenId: string) =>
  `collection:staff:${staffId}|${canteenId}`;

export const collectionIpAttemptKey = (canteenId: string, ip?: string) => {
  const value = ip?.trim();
  return value ? `collection:ip:${canteenId}|${value}` : undefined;
};

const TOKEN_KEY_DERIVATION_CONTEXT = 'aaacanteen:collection-token-v1';
const TOKEN_HMAC_DERIVATION_CONTEXT = 'aaacanteen:collection-token-hmac-v1';
const TEST_TOKEN_ENCRYPTION_KEY = 'aaacanteen-explicit-test-token-encryption-key-v1';

/** Resolves the dedicated encryption key; allows an explicit deterministic key only in NODE_ENV=test. */
function resolveTokenEncryptionSecret(opts: { requireDedicated?: boolean } = {}): string {
  const dedicated = process.env.TOKEN_ENCRYPTION_KEY?.trim();
  const isTest = process.env.NODE_ENV === 'test';
  const mustUseDedicated = Boolean(opts.requireDedicated) || !isTest;

  if (dedicated) {
    if (dedicated.length < 32) {
      throw new Error('TOKEN_ENCRYPTION_KEY must be set and at least 32 characters long');
    }
    return dedicated;
  }
  if (mustUseDedicated) {
    throw new Error('TOKEN_ENCRYPTION_KEY must be set and at least 32 characters long');
  }
  return TEST_TOKEN_ENCRYPTION_KEY;
}

/** Derives the AES-256-GCM key shared by runtime encryption/decryption and the backfill script. */
function deriveTokenEncryptionKey(secret: string): Buffer {
  return crypto.createHmac('sha256', secret).update(TOKEN_KEY_DERIVATION_CONTEXT).digest();
}

/** Derives a domain-separated HMAC-SHA256 key for keyed token fingerprints (supports optional TOKEN_HMAC_KEY). */
function getTokenHmacKey(): Buffer {
  const dedicatedHmac = process.env.TOKEN_HMAC_KEY?.trim();
  if (dedicatedHmac) {
    if (dedicatedHmac.length < 32) {
      throw new Error('TOKEN_HMAC_KEY must be at least 32 characters long');
    }
    return crypto.createHmac('sha256', dedicatedHmac).update(TOKEN_HMAC_DERIVATION_CONTEXT).digest();
  }
  return crypto.createHmac('sha256', resolveTokenEncryptionSecret()).update(TOKEN_HMAC_DERIVATION_CONTEXT).digest();
}

/** Computes a keyed HMAC-SHA256 fingerprint for new collection tokens and collection log entries. */
export const hmacTokenFingerprint = (input: string) =>
  `HMAC256:${crypto.createHmac('sha256', getTokenHmacKey()).update(normaliseToken(input), 'utf8').digest('hex')}`;

function getTokenEncryptionKey(): Buffer {
  return deriveTokenEncryptionKey(resolveTokenEncryptionSecret());
}

function logDecryptFailure(reason: 'invalid_format' | 'decrypt_failed', context?: { orderId?: string }): void {
  const orderRef = context?.orderId ? ` orderId=${context.orderId}` : '';
  console.error(`[collection-token] Failed to decrypt token_cipher (reason=${reason}${orderRef})`);
}

/** Validates TOKEN_ENCRYPTION_KEY (and optional TOKEN_HMAC_KEY) configuration. */
export function validateTokenEncryptionKey(opts: { requireDedicated?: boolean } = {}): void {
  resolveTokenEncryptionSecret(opts);
  const dedicatedHmac = process.env.TOKEN_HMAC_KEY?.trim();
  if (dedicatedHmac && dedicatedHmac.length < 32) {
    throw new Error('TOKEN_HMAC_KEY must be at least 32 characters long');
  }
}

/** Encrypts an active collection token with AES-256-GCM so plaintext tokens are never stored in DB. */
export function encryptToken(plaintext: string): string {
  const key = getTokenEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${ct.toString('hex')}`;
}

/** Decrypts an active collection token for authorized customer/order views; returns null if absent or invalid. */
export function decryptToken(encrypted?: string | null, context?: { orderId?: string }): string | null {
  if (encrypted === null || encrypted === undefined) return null;
  if (!encrypted.startsWith('v1:')) {
    logDecryptFailure('invalid_format', context);
    return null;
  }
  const parts = encrypted.split(':');
  if (parts.length !== 4) {
    logDecryptFailure('invalid_format', context);
    return null;
  }
  const [, ivHex, tagHex, ctHex] = parts;
  if (
    !/^[a-f0-9]{24}$/i.test(ivHex) ||
    !/^[a-f0-9]{32}$/i.test(tagHex) ||
    !/^[a-f0-9]+$/i.test(ctHex) ||
    ctHex.length % 2 !== 0
  ) {
    logDecryptFailure('invalid_format', context);
    return null;
  }
  const key = getTokenEncryptionKey();
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const plain = Buffer.concat([decipher.update(Buffer.from(ctHex, 'hex')), decipher.final()]);
    return plain.toString('utf8');
  } catch {
    logDecryptFailure('decrypt_failed', context);
    return null;
  }
}

/** Computes expiry timestamp for a collection token (defaults to 24h after max(now, pickupTime)). */
export function tokenExpiresAt(pickupTime?: Date | null, now = new Date()): Date {
  const hours = Number(process.env.COLLECTION_TOKEN_TTL_HOURS || 24);
  const ttlHours = Number.isFinite(hours) && hours > 0 ? hours : 24;
  const baseMs = Math.max(now.getTime(), pickupTime?.getTime() ?? 0);
  return new Date(baseMs + ttlHours * 3_600_000);
}

/** Atomic DB-backed brute-force limiter for collection verify/confirm endpoints. */
export async function enforceCollectionRateLimit(
  staffId: string,
  canteenId: string,
  ip?: string,
  database: typeof db = db,
) {
  const staffLimit = Number(process.env.COLLECTION_LIMIT || 10);
  const ipLimit = Number(process.env.COLLECTION_IP_LIMIT || 30);
  const primaryKey = collectionAttemptKey(staffId, canteenId);
  const ipKey = collectionIpAttemptKey(canteenId, ip);
  const increment = (tx: Tx, key: string) =>
    tx
      .insert(loginAttempts)
      .values({ key, count: 1, windowStart: new Date() })
      .onConflictDoUpdate({
        target: loginAttempts.key,
        set: {
          count: sql`case when ${loginAttempts.windowStart} < now() - interval '15 minutes' then 1 else ${loginAttempts.count} + 1 end`,
          windowStart: sql`case when ${loginAttempts.windowStart} < now() - interval '15 minutes' then now() else ${loginAttempts.windowStart} end`,
        },
      })
      .returning({ count: loginAttempts.count });

  const [primary, ipAttempt] = await database.transaction(async (tx) => {
    const [staffCount] = await increment(tx, primaryKey);
    const [ipCount] = ipKey ? await increment(tx, ipKey) : [undefined];
    return [staffCount, ipCount];
  });

  if (primary.count > staffLimit || (ipAttempt && ipAttempt.count > ipLimit)) {
    throw new HttpError(429, 'Too many invalid collection attempts. Try later.', 'RATE_LIMITED');
  }
}

/** Releases a single non-brute-force attempt without resetting concurrent failure counts. */
export async function releaseCollectionAttempt(
  staffId: string,
  canteenId: string,
  ip?: string,
  database: typeof db = db,
) {
  const keys = [collectionAttemptKey(staffId, canteenId), collectionIpAttemptKey(canteenId, ip)].filter(
    (key): key is string => !!key,
  );
  await database.transaction(async (tx) => {
    for (const key of keys) {
      await tx
        .update(loginAttempts)
        .set({
          count: sql`case when ${loginAttempts.windowStart} < now() - interval '15 minutes' then 0 else greatest(${loginAttempts.count} - 1, 0) end`,
        })
        .where(eq(loginAttempts.key, key));
    }
  });
}

export type ExpiryReason = 'TOKEN_TTL_EXPIRED' | 'CLOSING_TIME_PASSED';

async function evaluate(tx: Tx, canteenId: string, code: string, lock: boolean, now = new Date()) {
  const lookup = async (fingerprint: string) => {
    const q = tx
      .select({ t: collectionTokens, o: orders })
      .from(collectionTokens)
      .innerJoin(orders, eq(orders.id, collectionTokens.orderId))
      .where(eq(collectionTokens.tokenCode, fingerprint));
    const [found] = lock ? await q.for('update', { of: collectionTokens }) : await q;
    return found;
  };
  // Check keyed HMAC fingerprint first; fall back to legacy SHA-256 for pre-existing active 32-char tokens.
  const row = (await lookup(hmacTokenFingerprint(code))) ?? (await lookup(tokenFingerprint(code)));
  if (!row) return { result: 'INVALID_TOKEN' as Result };
  const { t, o } = row;
  if (t.canteenId !== canteenId) return { result: 'WRONG_CANTEEN' as Result }; // reveals nothing about the order
  if (t.status === 'COLLECTED' || o.status === 'COLLECTED') {
    return { result: 'ALREADY_COLLECTED' as Result, order: o, token: t };
  }
  if (t.status === 'CANCELLED' || o.status === 'CANCELLED') {
    return { result: 'INVALID_TOKEN' as Result, order: o, token: t };
  }
  if (t.status === 'EXPIRED' || (t.expiresAt && t.expiresAt.getTime() <= now.getTime())) {
    return { result: 'EXPIRED' as Result, reason: 'TOKEN_TTL_EXPIRED' as ExpiryReason, order: o, token: t };
  }
  if (t.status !== 'ACTIVE') return { result: 'INVALID_TOKEN' as Result, order: o, token: t };

  // Check current effective daily closing time (Asia/Kolkata). Under `lock`, take FOR SHARE on the canteen row
  // so concurrent daily-hours updates (FOR UPDATE) serialize atomically with collection confirmation.
  const scheduleDate = orderCollectionDate(o);
  const hours = await resolveEffectiveDailyHours(tx, canteenId, scheduleDate, { lockShare: lock, now });
  if (isPastEffectiveClosingTime(hours.effectiveClosingAt, now)) {
    return {
      result: 'EXPIRED' as Result,
      reason: 'CLOSING_TIME_PASSED' as ExpiryReason,
      scheduleDate: hours.scheduleDate,
      closingTime: hours.closingTime,
      effectiveClosingAt: hours.effectiveClosingAt,
      order: o,
      token: t,
    };
  }

  if (o.status !== 'READY') return { result: 'NOT_READY' as Result, order: o, token: t };
  const [pay] = await tx.select().from(payments).where(eq(payments.orderId, o.id));
  if (!pay || pay.status !== 'PAID') return { result: 'PAYMENT_PENDING' as Result, order: o, token: t };
  return {
    result: 'SUCCESS' as Result,
    scheduleDate: hours.scheduleDate,
    closingTime: hours.closingTime,
    effectiveClosingAt: hours.effectiveClosingAt,
    order: o,
    token: t,
  };
}

export async function logAttempt(
  staffId: string | null,
  canteenId: string | null,
  input: string,
  result: Result,
  orderId?: string,
) {
  await db.insert(collectionLogs).values({
    staffId,
    canteenId,
    tokenInput: hmacTokenFingerprint(input),
    result,
    orderId,
  });
}

/** Read-only check; never consumes the token. */
export async function verifyToken(staffId: string, canteenId: string, raw: string) {
  const code = normaliseToken(raw);
  const now = new Date();
  const r = await db.transaction((tx) => evaluate(tx, canteenId, code, false, now));
  if (r.result !== 'SUCCESS') await logAttempt(staffId, canteenId, code, r.result, r.order?.id);
  return r;
}

/**
 * One-time collection. The token row is locked FOR UPDATE, the canteen row is locked FOR SHARE
 * (serializing against concurrent daily closing-time updates), re-validated against both token TTL
 * and current effective daily closing time, then flipped with `UPDATE ... WHERE status='ACTIVE' AND expires_at > now()`.
 */
export async function confirmCollection(staffId: string, canteenId: string, raw: string) {
  const code = normaliseToken(raw);
  const r = await db.transaction(async (tx) => {
    const now = new Date();
    const ev = await evaluate(tx, canteenId, code, true, now);
    if (ev.result === 'EXPIRED' && ev.token && ev.token.status === 'ACTIVE') {
      // Only permanently mark EXPIRED and wipe tokenCipher when the independent token TTL has elapsed.
      // Closing-time rejections keep the cipher intact so a subsequent same-day closing-time extension takes effect immediately.
      if (ev.reason === 'TOKEN_TTL_EXPIRED' || ev.token.expiresAt.getTime() <= now.getTime()) {
        await tx
          .update(collectionTokens)
          .set({ status: 'EXPIRED', tokenCipher: null })
          .where(and(eq(collectionTokens.id, ev.token.id), eq(collectionTokens.status, 'ACTIVE')));
      }
      return ev;
    }
    if (ev.result !== 'SUCCESS') return ev;
    if (ev.effectiveClosingAt && isPastEffectiveClosingTime(ev.effectiveClosingAt, now)) {
      return {
        result: 'EXPIRED' as Result,
        reason: 'CLOSING_TIME_PASSED' as ExpiryReason,
        scheduleDate: ev.scheduleDate,
        closingTime: ev.closingTime,
        effectiveClosingAt: ev.effectiveClosingAt,
        order: ev.order,
        token: ev.token,
      };
    }
    const upd = await tx
      .update(collectionTokens)
      .set({ status: 'COLLECTED', collectedById: staffId, collectedAt: now, tokenCipher: null })
      .where(
        and(
          eq(collectionTokens.id, ev.token!.id),
          eq(collectionTokens.status, 'ACTIVE'),
          sql`${collectionTokens.expiresAt} > ${now}`,
        ),
      )
      .returning();
    if (!upd.length) {
      if (ev.token!.expiresAt.getTime() <= now.getTime()) {
        await tx
          .update(collectionTokens)
          .set({ status: 'EXPIRED', tokenCipher: null })
          .where(and(eq(collectionTokens.id, ev.token!.id), eq(collectionTokens.status, 'ACTIVE')));
        return { result: 'EXPIRED' as Result, reason: 'TOKEN_TTL_EXPIRED' as ExpiryReason, order: ev.order, token: ev.token };
      }
      return { result: 'ALREADY_COLLECTED' as Result, order: ev.order, token: ev.token };
    }
    const [o] = await tx
      .update(orders)
      .set({ status: 'COLLECTED', collectedAt: now })
      .where(eq(orders.id, ev.order!.id))
      .returning();
    await tx
      .update(stationOrders)
      .set({ status: 'COLLECTED', updatedById: staffId, updatedAt: now })
      .where(and(eq(stationOrders.orderId, ev.order!.id), eq(stationOrders.station, 'COUNTER')));
    return { ...ev, order: o };
  });
  await logAttempt(staffId, canteenId, code, r.result, r.order?.id);
  return r;
}
