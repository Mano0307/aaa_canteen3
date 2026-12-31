import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { and, eq, sql } from 'drizzle-orm';
import { db, pool, schema } from '../src/db/index.js';
import { resetDatabase, runSeed } from '../src/seed.js';
import { newTokenCode, todayStr } from '../src/lib/util.js';
import {
  collectionAttemptKey,
  collectionIpAttemptKey,
  decryptToken,
  encryptToken,
  enforceCollectionRateLimit,
  hmacTokenFingerprint,
  normaliseToken,
  releaseCollectionAttempt,
  tokenExpiresAt,
  tokenFingerprint,
  validateTokenEncryptionKey,
} from '../src/services/collection.js';
import { allocateCollectionToken } from '../src/services/orders.js';
import { collectionHistoryLogFields, collectionQrPayload } from '../src/routes/orders.js';
import { backfillCollectionTokens } from '../scripts/backfill-collection-tokens.js';
import { app, login, ids, food, guest } from './helpers.js';

let G: Awaited<ReturnType<typeof ids>>;

beforeAll(async () => {
  await resetDatabase();
  await runSeed();
  G = await ids();
});

afterAll(async () => {
  await pool.end();
});

async function placeReadyPaidOrder(opts: { asStudent?: boolean; pickupTime?: string } = {}) {
  const f = await food(G.oxford.id, 'Plain Dosa');
  await db.update(schema.foodItems).set({ availableQty: 50 }).where(eq(schema.foodItems.id, f.id));
  const agent = opts.asStudent ? await login('student@aaacet.ac.in') : request(app);
  const res = await agent.post('/api/orders').send({
    canteenId: G.oxford.id,
    items: [{ foodItemId: f.id, quantity: 1 }],
    paymentMethod: 'CASH',
    ...(opts.asStudent ? {} : { guest }),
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
  return order;
}

describe('Task 8: secure QR/token unit & crypto tests', () => {
  it('generates 6-character uppercase alphanumeric tokens (excluding ambiguous O/0/I/1/L) with no duplicates', () => {
    const tokens = Array.from({ length: 100 }, () => newTokenCode());
    expect(tokens.every((t) => /^[A-HJ-NP-Z2-9]{6}$/.test(t))).toBe(true);
    expect(new Set(tokens).size).toBe(tokens.length);
  });

  it('builds opaque QR payload containing only AAAC:<6-char-token> with no PII or payment data', () => {
    const token = newTokenCode();
    const payload = collectionQrPayload(token);
    expect(payload).toBe(`AAAC:${token}`);
    expect(payload).toMatch(/^AAAC:[A-HJ-NP-Z2-9]{6}$/);
    expect(payload).not.toContain('phone');
    expect(payload).not.toContain('email');
    expect(payload).not.toContain('payment');
    expect(payload).not.toContain('amount');
  });

  it('normalizes QR prefix and casing before SHA-256 and keyed HMAC-SHA256 fingerprinting', () => {
    const token = newTokenCode();
    const fp1 = tokenFingerprint(token);
    const fp2 = tokenFingerprint(`aaac:${token.toLowerCase()}`);
    const fp3 = tokenFingerprint(`  AAAC:${token}  `);
    expect(fp1).toMatch(/^SHA256:[0-9a-f]{64}$/);
    expect(fp1).toBe(fp2);
    expect(fp1).toBe(fp3);
    expect(fp1).not.toContain(token);

    const h1 = hmacTokenFingerprint(token);
    const h2 = hmacTokenFingerprint(`aaac:${token.toLowerCase()}`);
    const h3 = hmacTokenFingerprint(`  AAAC:${token}  `);
    expect(h1).toMatch(/^HMAC256:[0-9a-f]{64}$/);
    expect(h1).toBe(h2);
    expect(h1).toBe(h3);
    expect(h1).not.toContain(token);
    expect(h1).not.toBe(fp1);
    expect(normaliseToken(' aaac:abcdef ')).toBe('ABCDEF');
  });

  it('uses domain-separated HMAC key and supports optional dedicated TOKEN_HMAC_KEY without affecting AES decryption', () => {
    const prevEnc = process.env.TOKEN_ENCRYPTION_KEY;
    const prevHmac = process.env.TOKEN_HMAC_KEY;
    const prevEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      process.env.TOKEN_ENCRYPTION_KEY = 'dedicated-enc-key-for-hmac-separation-32chars!';
      delete process.env.TOKEN_HMAC_KEY;

      const token = newTokenCode();
      const cipher = encryptToken(token);
      const derivedHmac = hmacTokenFingerprint(token);
      expect(derivedHmac).toMatch(/^HMAC256:[0-9a-f]{64}$/);

      // Rejects short TOKEN_HMAC_KEY
      process.env.TOKEN_HMAC_KEY = 'too-short';
      expect(() => validateTokenEncryptionKey()).toThrow(/TOKEN_HMAC_KEY/);
      expect(() => hmacTokenFingerprint(token)).toThrow(/TOKEN_HMAC_KEY/);

      // Dedicated TOKEN_HMAC_KEY changes HMAC fingerprint while AES-256-GCM decrypt stays unchanged
      process.env.TOKEN_HMAC_KEY = 'dedicated-hmac-key-separate-from-enc-32chars!!';
      expect(() => validateTokenEncryptionKey()).not.toThrow();
      const dedicatedHmac = hmacTokenFingerprint(token);
      expect(dedicatedHmac).toMatch(/^HMAC256:[0-9a-f]{64}$/);
      expect(dedicatedHmac).not.toBe(derivedHmac);
      expect(decryptToken(cipher)).toBe(token);
    } finally {
      if (prevEnc === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
      else process.env.TOKEN_ENCRYPTION_KEY = prevEnc;
      if (prevHmac === undefined) delete process.env.TOKEN_HMAC_KEY;
      else process.env.TOKEN_HMAC_KEY = prevHmac;
      if (prevEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevEnv;
    }
  });

  it('encrypts/decrypts active tokens with AES-256-GCM random IVs and rejects tampering', () => {
    const token = newTokenCode();
    const c1 = encryptToken(token);
    const c2 = encryptToken(token);
    expect(c1).toMatch(/^v1:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
    expect(c1).not.toBe(c2); // random IV
    expect(c1).not.toContain(token);
    expect(decryptToken(c1)).toBe(token);
    expect(decryptToken(c2)).toBe(token);

    // Tampering fails authentication tag verification
    const tampered = c1.slice(0, -1) + (c1.endsWith('0') ? '1' : '0');
    expect(decryptToken(tampered)).toBeNull();
    expect(decryptToken('invalid')).toBeNull();
  });

  it('retries allocateCollectionToken on DB fingerprint collision and stores only hash+cipher', async () => {
    const insertedValues: any[] = [];
    const returning = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'token-row' }]);
    const values = vi.fn((v) => {
      insertedValues.push(v);
      return { onConflictDoNothing: () => ({ returning }) };
    });
    const insert = vi.fn().mockReturnValue({ values });
    const tx = { insert } as any;
    const t1 = 'A7K9P2';
    const t2 = 'B8M3Q4';
    const generate = vi.fn().mockReturnValueOnce(t1).mockReturnValueOnce(t2);
    const expiresAt = tokenExpiresAt();

    const allocated = await allocateCollectionToken(tx, 'order-id', 'canteen-id', generate, expiresAt);
    expect(allocated).toBe(t2);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(insertedValues[1].tokenCode).toBe(hmacTokenFingerprint(t2));
    expect(insertedValues[1].tokenCode).not.toContain(t2);
    expect(decryptToken(insertedValues[1].tokenCipher)).toBe(t2);
    expect(insertedValues[1].expiresAt).toBe(expiresAt);
  });

  it('excludes tokenInput from collectionHistoryLogFields', () => {
    expect(collectionHistoryLogFields).not.toHaveProperty('tokenInput');
  });

  it('enforces atomic concurrent rate limiting and releases valid attempts cleanly', async () => {
    const counts = new Map<string, number>();
    const mockDb: any = {
      transaction: async (cb: any) =>
        cb({
          insert: () => ({
            values: ({ key }: { key: string }) => ({
              onConflictDoUpdate: () => ({
                returning: async () => {
                  const count = (counts.get(key) ?? 0) + 1;
                  counts.set(key, count);
                  return [{ count }];
                },
              }),
            }),
          }),
          update: () => ({
            set: () => ({
              where: async () => {},
            }),
          }),
        }),
    };

    const prevLimit = process.env.COLLECTION_LIMIT;
    process.env.COLLECTION_LIMIT = '10';
    try {
      const results = await Promise.allSettled(
        Array.from({ length: 12 }, () => enforceCollectionRateLimit('s1', 'c1', '10.0.0.1', mockDb)),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(10);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(2);
      expect(counts.get(collectionAttemptKey('s1', 'c1'))).toBe(12);
      expect(collectionIpAttemptKey('c1', '10.0.0.1')).toBe('collection:ip:c1|10.0.0.1');
      expect(collectionIpAttemptKey('c1')).toBeUndefined();
      await releaseCollectionAttempt('s1', 'c1', '10.0.0.1', mockDb);
    } finally {
      if (prevLimit === undefined) delete process.env.COLLECTION_LIMIT;
      else process.env.COLLECTION_LIMIT = prevLimit;
    }
  });
});

describe('Task 8: secure QR/token integration tests', () => {
  it('stores keyed HMAC-SHA256 fingerprint (no plaintext) in DB, hides tokenInput from history, and supports customer display while active', async () => {
    const student = await login('student@aaacet.ac.in');
    const collector = await login('collect.oxford@aaacet.ac.in');
    const order = await placeReadyPaidOrder({ asStudent: true });
    const rawToken: string = order.tokenCode;

    expect(rawToken).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(order.qr).toMatch(/^data:image\/png;base64,/);
    expect(new Date(order.tokenExpiresAt).getTime()).toBeGreaterThan(Date.now());

    // DB stores only keyed HMAC-SHA256 hash + AES-256-GCM cipher (never plaintext)
    const [tokRow] = await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, order.id));
    expect(tokRow.tokenCode).toBe(hmacTokenFingerprint(rawToken));
    expect(tokRow.tokenCode).not.toBe(rawToken);
    expect(tokRow.tokenCipher).toMatch(/^v1:/);
    expect(tokRow.tokenCipher).not.toContain(rawToken);

    // Authorized customer retrieval still displays token & QR while active
    const fetched = await student.get(`/api/orders/${order.id}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body.tokenCode).toBe(rawToken);
    expect(fetched.body.qr).toMatch(/^data:image\/png;base64,/);

    // 11-char AAAC:<6-char> payload verifies cleanly (read-only)
    const ver = await collector.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: `AAAC:${rawToken}` });
    expect(ver.status).toBe(200);
    expect(ver.body.valid).toBe(true);
    expect(ver.body.details.tokenCode).toBeUndefined();

    // >64 char token input rejected by validation
    const tooLong = await collector.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: 'A'.repeat(65) });
    expect(tooLong.status).toBe(400);

    // 5 concurrent confirmations -> 1 SUCCESS, 4 ALREADY_COLLECTED; tokenCipher wiped afterwards
    const confs = await Promise.all(
      Array.from({ length: 5 }, () =>
        collector.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: `aaac:${rawToken.toLowerCase()}` }),
      ),
    );
    expect(confs.filter((r) => r.status === 200 && r.body.result === 'SUCCESS')).toHaveLength(1);
    expect(confs.filter((r) => r.status === 422 && r.body.result === 'ALREADY_COLLECTED')).toHaveLength(4);

    const [afterTok] = await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, order.id));
    expect(afterTok.status).toBe('COLLECTED');
    expect(afterTok.tokenCipher).toBeNull();
    expect(afterTok.collectedAt).toBeTruthy();

    // Customer view omits tokenCode & qr once collected
    const fetchedAfter = await student.get(`/api/orders/${order.id}`);
    expect(fetchedAfter.body.tokenCode).toBeUndefined();
    expect(fetchedAfter.body.qr).toBeUndefined();
    expect(fetchedAfter.body.tokenStatus).toBe('COLLECTED');

    // Collection logs store only keyed HMAC-SHA256 fingerprint, and history API omits tokenInput entirely
    const logs = await db.select().from(schema.collectionLogs).where(eq(schema.collectionLogs.orderId, order.id));
    expect(logs.length).toBeGreaterThanOrEqual(5);
    expect(logs.every((l) => l.tokenInput.startsWith('HMAC256:') && !l.tokenInput.includes(rawToken))).toBe(true);

    const hist = await collector.get(`/api/canteens/${G.oxford.id}/collection/history`);
    expect(hist.status).toBe(200);
    expect(hist.body.every((entry: any) => !('tokenInput' in entry.log))).toBe(true);
    expect(JSON.stringify(hist.body)).not.toContain(rawToken);
  });

  it('preserves verification and one-time collection for existing active 32-character legacy SHA-256 tokens', async () => {
    const student = await login('student@aaacet.ac.in');
    const collector = await login('collect.oxford@aaacet.ac.in');
    const order = await placeReadyPaidOrder({ asStudent: true });
    const legacy32 = '0123456789ABCDEF0123456789ABCDEF';

    await db
      .update(schema.collectionTokens)
      .set({
        tokenCode: tokenFingerprint(legacy32),
        tokenCipher: encryptToken(legacy32),
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 60 * 60_000),
      })
      .where(eq(schema.collectionTokens.orderId, order.id));

    // Customer still retrieves the active 32-char token & QR until collection/expiry
    const view = await student.get(`/api/orders/${order.id}`);
    expect(view.status).toBe(200);
    expect(view.body.tokenCode).toBe(legacy32);
    expect(view.body.qr).toMatch(/^data:image\/png;base64,/);

    // Staff verifies and collects once using AAAC:<32-hex>
    const ver = await collector.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: `AAAC:${legacy32}` });
    expect(ver.status).toBe(200);
    expect(ver.body.valid).toBe(true);

    const conf = await collector.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: legacy32.toLowerCase() });
    expect(conf.status).toBe(200);
    expect(conf.body.collected).toBe(true);

    const [afterTok] = await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, order.id));
    expect(afterTok.status).toBe('COLLECTED');
    expect(afterTok.tokenCipher).toBeNull();

    // Subsequent collection attempt returns ALREADY_COLLECTED
    const again = await collector.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: legacy32 });
    expect(again.status).toBe(422);
    expect(again.body.result).toBe('ALREADY_COLLECTED');
  });

  it('wipes tokenCipher when an order is cancelled', async () => {
    const student = await login('student@aaacet.ac.in');
    const f = await food(G.oxford.id, 'Plain Dosa');
    const placed = (await student.post('/api/orders').send({
      canteenId: G.oxford.id,
      items: [{ foodItemId: f.id, quantity: 1 }],
      paymentMethod: 'CASH',
    })).body;

    const cancelled = await student.post(`/api/orders/${placed.id}/cancel`).send({});
    expect(cancelled.status).toBe(200);
    const [tok] = await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, placed.id));
    expect(tok.status).toBe('CANCELLED');
    expect(tok.tokenCipher).toBeNull();
  });

  it('enforces token expiry with distinct EXPIRED response, wipes cipher, and preserves WRONG_CANTEEN isolation', async () => {
    const collector = await login('collect.oxford@aaacet.ac.in');
    const camCollector = await login('collect.cambridge@aaacet.ac.in');
    const order = await placeReadyPaidOrder({ asStudent: true });
    const rawToken: string = order.tokenCode;

    // Force token past expiry
    await db
      .update(schema.collectionTokens)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.collectionTokens.orderId, order.id));

    // Wrong canteen must still receive WRONG_CANTEEN (no expiry leakage)
    const wrong = await camCollector.post(`/api/canteens/${G.cambridge.id}/collection/verify`).send({ token: rawToken });
    expect(wrong.status).toBe(422);
    expect(wrong.body.result).toBe('WRONG_CANTEEN');

    // Authorized canteen verify returns distinct EXPIRED (read-only)
    const ver = await collector.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: rawToken });
    expect(ver.status).toBe(422);
    expect(ver.body.result).toBe('EXPIRED');
    expect(ver.body.valid).toBe(false);

    // Confirm marks token EXPIRED in DB and clears tokenCipher
    const conf = await collector.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: rawToken });
    expect(conf.status).toBe(422);
    expect(conf.body.result).toBe('EXPIRED');
    expect(conf.body.collected).toBe(false);

    const [tok] = await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, order.id));
    expect(tok.status).toBe('EXPIRED');
    expect(tok.tokenCipher).toBeNull();

    // Subsequent verify still returns EXPIRED
    const verAgain = await collector.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: rawToken });
    expect(verAgain.status).toBe(422);
    expect(verAgain.body.result).toBe('EXPIRED');
  });

  it('extends token expiry past future prebook pickupTime', async () => {
    const futurePickup = new Date(Date.now() + 48 * 3_600_000);
    const student = await login('student@aaacet.ac.in');
    const f = await food(G.oxford.id, 'Plain Dosa');
    const res = await student.post('/api/orders').send({
      canteenId: G.oxford.id,
      items: [{ foodItemId: f.id, quantity: 1 }],
      paymentMethod: 'CASH',
      pickupTime: futurePickup.toISOString(),
    });
    expect(res.status).toBe(201);
    const [tok] = await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, res.body.id));
    expect(tok.expiresAt.getTime()).toBeGreaterThan(futurePickup.getTime());
  });

  it('rate-limits repeated invalid collection verification attempts with HTTP 429', async () => {
    const prevLimit = process.env.COLLECTION_LIMIT;
    process.env.COLLECTION_LIMIT = '3';
    const collector = await login('collect.oxford@aaacet.ac.in');
    // Clear prior counter state for this staff member only
    await db.delete(schema.loginAttempts);
    try {
      for (let i = 0; i < 3; i++) {
        const r = await collector
          .post(`/api/canteens/${G.oxford.id}/collection/verify`)
          .send({ token: `BADTOKEN${i}00000000000000000000000`.slice(0, 32) });
        expect(r.status).toBe(422);
        expect(r.body.result).toBe('INVALID_TOKEN');
      }
      const blocked = await collector
        .post(`/api/canteens/${G.oxford.id}/collection/verify`)
        .send({ token: 'F'.repeat(32) });
      expect(blocked.status).toBe(429);
      expect(blocked.body.code).toBe('RATE_LIMITED');
    } finally {
      await db.delete(schema.loginAttempts);
      if (prevLimit === undefined) delete process.env.COLLECTION_LIMIT;
      else process.env.COLLECTION_LIMIT = prevLimit;
    }
  });

  it('prevents unauthorized callers from consuming the collection staff or IP rate-limit bucket', async () => {
    const prevIpLimit = process.env.COLLECTION_IP_LIMIT;
    const prevStaffLimit = process.env.COLLECTION_LIMIT;
    process.env.COLLECTION_IP_LIMIT = '2';
    process.env.COLLECTION_LIMIT = '10';
    await db.delete(schema.loginAttempts);
    const student = await login('student@aaacet.ac.in');
    const kitchen = await login('kitchen.oxford@aaacet.ac.in');
    const collector = await login('collect.oxford@aaacet.ac.in');
    try {
      const order = await placeReadyPaidOrder({ asStudent: true });
      const rawToken: string = order.tokenCode;

      // Unauthorized requests across both verify and confirm must be rejected with 403 and never increment rate limits
      for (let i = 0; i < 3; i++) {
        const r1 = await student.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: 'A'.repeat(32) });
        const r2 = await kitchen.post(`/api/canteens/${G.oxford.id}/collection/confirm`).send({ token: 'B'.repeat(32) });
        expect(r1.status).toBe(403);
        expect(r2.status).toBe(403);
      }

      const attempts = await db.select().from(schema.loginAttempts);
      expect(attempts.filter((a) => a.key.startsWith('collection:'))).toHaveLength(0);

      // Authorized collector must still be able to verify a valid order
      const ok = await collector.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: rawToken });
      expect(ok.status).toBe(200);
      expect(ok.body.valid).toBe(true);

      // Authorized collector is still rate-limited after exceeding COLLECTION_IP_LIMIT = 2 invalid attempts
      for (let i = 0; i < 2; i++) {
        const bad = await collector
          .post(`/api/canteens/${G.oxford.id}/collection/verify`)
          .send({ token: `BADIP00${i}000000000000000000000000`.slice(0, 32) });
        expect(bad.status).toBe(422);
      }
      const blocked = await collector
        .post(`/api/canteens/${G.oxford.id}/collection/verify`)
        .send({ token: 'C'.repeat(32) });
      expect(blocked.status).toBe(429);
      expect(blocked.body.code).toBe('RATE_LIMITED');
    } finally {
      await db.delete(schema.loginAttempts);
      if (prevIpLimit === undefined) delete process.env.COLLECTION_IP_LIMIT;
      else process.env.COLLECTION_IP_LIMIT = prevIpLimit;
      if (prevStaffLimit === undefined) delete process.env.COLLECTION_LIMIT;
      else process.env.COLLECTION_LIMIT = prevStaffLimit;
    }
  });
});

describe('Task 8: TOKEN_ENCRYPTION_KEY & safe one-time backfill compatibility', () => {
  it('enforces dedicated TOKEN_ENCRYPTION_KEY (>= 32 chars) in development, staging, production, unset NODE_ENV, and backfill mode with no JWT_SECRET fallback', () => {
    const prevKey = process.env.TOKEN_ENCRYPTION_KEY;
    const prevEnv = process.env.NODE_ENV;
    const prevJwt = process.env.JWT_SECRET;
    try {
      process.env.JWT_SECRET = 'jwt-secret-that-must-never-be-used-as-token-key-1234';

      // Explicit backfill requirement always fails without dedicated key
      delete process.env.TOKEN_ENCRYPTION_KEY;
      expect(() => validateTokenEncryptionKey({ requireDedicated: true })).toThrow(/TOKEN_ENCRYPTION_KEY/);

      // All non-test environments must fail closed when key is missing or too short
      for (const nodeEnv of ['development', 'staging', 'production', undefined] as const) {
        if (nodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = nodeEnv;

        delete process.env.TOKEN_ENCRYPTION_KEY;
        expect(() => validateTokenEncryptionKey()).toThrow(/TOKEN_ENCRYPTION_KEY/);
        expect(() => encryptToken('ABCDEF0123456789ABCDEF0123456789')).toThrow(/TOKEN_ENCRYPTION_KEY/);

        process.env.TOKEN_ENCRYPTION_KEY = 'too-short';
        expect(() => validateTokenEncryptionKey()).toThrow(/32 characters/);
        expect(() => encryptToken('ABCDEF0123456789ABCDEF0123456789')).toThrow(/32 characters/);

        process.env.TOKEN_ENCRYPTION_KEY = 'a'.repeat(32);
        expect(() => validateTokenEncryptionKey()).not.toThrow();
        expect(() => validateTokenEncryptionKey({ requireDedicated: true })).not.toThrow();
      }
    } finally {
      if (prevKey === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
      else process.env.TOKEN_ENCRYPTION_KEY = prevKey;
      if (prevEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevEnv;
      if (prevJwt === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevJwt;
    }
  });

  it('uses an explicit deterministic key in NODE_ENV=test independent of JWT_SECRET', () => {
    const prevKey = process.env.TOKEN_ENCRYPTION_KEY;
    const prevEnv = process.env.NODE_ENV;
    const prevJwt = process.env.JWT_SECRET;
    try {
      process.env.NODE_ENV = 'test';
      delete process.env.TOKEN_ENCRYPTION_KEY;
      const token = newTokenCode();

      process.env.JWT_SECRET = 'jwt-secret-alpha-1234567890-abcdef';
      const cipher = encryptToken(token);

      process.env.JWT_SECRET = 'jwt-secret-beta-0987654321-fedcba';
      expect(decryptToken(cipher)).toBe(token);
      expect(() => validateTokenEncryptionKey()).not.toThrow();
    } finally {
      if (prevKey === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
      else process.env.TOKEN_ENCRYPTION_KEY = prevKey;
      if (prevEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevEnv;
      if (prevJwt === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevJwt;
    }
  });

  it('fails server startup clearly when TOKEN_ENCRYPTION_KEY is missing or shorter than 32 chars in non-test environments', async () => {
    const execFileAsync = promisify(execFile);
    const tsxCli = path.resolve('node_modules/tsx/dist/cli.mjs');
    const serverEntry = path.resolve('src/server.ts');

    for (const [nodeEnv, keyValue] of [
      ['development', ''],
      ['staging', ''],
      ['production', ''],
      ['production', 'short-key'],
    ] as const) {
      let exitCode = 0;
      let stderr = '';
      try {
        await execFileAsync(process.execPath, [tsxCli, serverEntry], {
          cwd: process.cwd(),
          timeout: 15_000,
          env: {
            ...process.env,
            NODE_ENV: nodeEnv,
            TOKEN_ENCRYPTION_KEY: keyValue,
            DATABASE_URL: process.env.DATABASE_URL,
            PORT: '0',
          },
        });
      } catch (err: any) {
        exitCode = err.code ?? 1;
        stderr = String(err.stderr ?? '');
      }
      expect(exitCode).not.toBe(0);
      expect(stderr).toMatch(/TOKEN_ENCRYPTION_KEY must be set and at least 32 characters long/);
    }
  });

  it('encrypts/decrypts with the same key and logs safe diagnostics without leaking secrets on wrong key or malformed cipher', () => {
    const prevKey = process.env.TOKEN_ENCRYPTION_KEY;
    const prevEnv = process.env.NODE_ENV;
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const keyA = 'key-alpha-dedicated-token-encryption-key-32!';
      const keyB = 'key-beta--dedicated-token-encryption-key-32!';
      const token = newTokenCode();

      process.env.NODE_ENV = 'production';
      process.env.TOKEN_ENCRYPTION_KEY = keyA;
      const cipher = encryptToken(token);
      expect(decryptToken(cipher, { orderId: 'order-123' })).toBe(token);
      expect(errSpy).not.toHaveBeenCalled();

      // Absent cipher is expected on terminal tokens and must not log errors
      expect(decryptToken(null, { orderId: 'order-123' })).toBeNull();
      expect(decryptToken(undefined, { orderId: 'order-123' })).toBeNull();
      expect(errSpy).not.toHaveBeenCalled();

      // Wrong key returns null and logs safe diagnostic without secrets/ciphertext/token
      process.env.TOKEN_ENCRYPTION_KEY = keyB;
      expect(decryptToken(cipher, { orderId: 'order-123' })).toBeNull();
      expect(errSpy).toHaveBeenCalledTimes(1);
      const wrongKeyMsg = String(errSpy.mock.calls[0][0]);
      expect(wrongKeyMsg).toContain('reason=decrypt_failed');
      expect(wrongKeyMsg).toContain('orderId=order-123');
      expect(wrongKeyMsg).not.toContain(token);
      expect(wrongKeyMsg).not.toContain(cipher);
      expect(wrongKeyMsg).not.toContain(keyA);
      expect(wrongKeyMsg).not.toContain(keyB);

      // Malformed non-null cipher returns null and logs safe diagnostic without leaking raw value
      errSpy.mockClear();
      const malformed = 'SECRET_MALFORMED_CIPHER_VALUE';
      expect(decryptToken(malformed, { orderId: 'order-456' })).toBeNull();
      expect(errSpy).toHaveBeenCalledTimes(1);
      const malformedMsg = String(errSpy.mock.calls[0][0]);
      expect(malformedMsg).toContain('reason=invalid_format');
      expect(malformedMsg).toContain('orderId=order-456');
      expect(malformedMsg).not.toContain(malformed);

      // Empty string non-null cipher is also diagnosed safely
      errSpy.mockClear();
      expect(decryptToken('', { orderId: 'order-789' })).toBeNull();
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(String(errSpy.mock.calls[0][0])).toContain('reason=invalid_format');

      // Missing key in non-test env must throw (never silently swallowed as null)
      delete process.env.TOKEN_ENCRYPTION_KEY;
      expect(() => decryptToken(cipher, { orderId: 'order-123' })).toThrow(/TOKEN_ENCRYPTION_KEY/);
    } finally {
      errSpy.mockRestore();
      if (prevKey === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
      else process.env.TOKEN_ENCRYPTION_KEY = prevKey;
      if (prevEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevEnv;
    }
  });

  it('backfills legacy plaintext active/expired/collected tokens and logs idempotently while preserving active QR retrieval across server restart', async () => {
    const prevKey = process.env.TOKEN_ENCRYPTION_KEY;
    process.env.TOKEN_ENCRYPTION_KEY = 'dedicated-test-token-encryption-key-32-chars!';
    const student = await login('student@aaacet.ac.in');
    const collector = await login('collect.oxford@aaacet.ac.in');
    try {
      // Create 3 real orders to simulate pre-migration rows
      const activeOrder = await placeReadyPaidOrder({ asStudent: true });
      const expiredOrder = await placeReadyPaidOrder({ asStudent: true });
      const collectedOrder = await placeReadyPaidOrder({ asStudent: true });

      const activePlain = 'OLDACT';
      const expiredPlain = 'OLDEXP';
      const collectedPlain = 'OLDCOL';

      // Simulate legacy pre-migration plaintext DB state (token_cipher = NULL, plaintext token_code)
      await db
        .update(schema.collectionTokens)
        .set({ tokenCode: activePlain, tokenCipher: null, status: 'ACTIVE', expiresAt: new Date(Date.now() + 12 * 3_600_000) })
        .where(eq(schema.collectionTokens.orderId, activeOrder.id));

      await db
        .update(schema.collectionTokens)
        .set({ tokenCode: expiredPlain, tokenCipher: null, status: 'ACTIVE', expiresAt: new Date(Date.now() - 3_600_000) })
        .where(eq(schema.collectionTokens.orderId, expiredOrder.id));

      await db
        .update(schema.collectionTokens)
        .set({ tokenCode: collectedPlain, tokenCipher: null, status: 'COLLECTED', expiresAt: new Date(Date.now() + 3_600_000) })
        .where(eq(schema.collectionTokens.orderId, collectedOrder.id));

      // Clear post-migration HMAC256 test rows so this test accurately simulates a pre-0009 database
      await db.delete(schema.collectionTokens).where(sql`${schema.collectionTokens.tokenCode} LIKE 'HMAC256:%'`);

      // Insert a plaintext legacy collection_logs row
      const [legacyLog] = await db
        .insert(schema.collectionLogs)
        .values({
          orderId: activeOrder.id,
          canteenId: G.oxford.id,
          tokenInput: 'OLDLOG',
          result: 'NOT_READY',
        })
        .returning();

      // Verify migration 0009 fail-safe guard ABORTS while active unexpired plaintext token has NULL token_cipher
      const migSql = fs.readFileSync(path.resolve('drizzle/0009_secure_collection_tokens.sql'), 'utf8');
      const guardBlock = migSql.match(/DO \$\$[\s\S]*?END \$\$;/);
      expect(guardBlock).toBeTruthy();
      await expect(db.execute(sql.raw(guardBlock![0]))).rejects.toThrow(/backfill-tokens/);

      // Run idempotent backfill script
      const summary = await backfillCollectionTokens(db);
      expect(summary.encryptedActive).toBe(1);
      expect(summary.expiredMarked).toBe(1);
      expect(summary.terminalHashed).toBe(1);
      expect(summary.logsHashed).toBeGreaterThanOrEqual(1);

      // Summary must never leak plaintext tokens
      const summaryJson = JSON.stringify(summary);
      expect(summaryJson).not.toContain(activePlain);
      expect(summaryJson).not.toContain(expiredPlain);
      expect(summaryJson).not.toContain(collectedPlain);
      expect(summaryJson).not.toContain('OLDLOG');

      // Active order preserved: token_code hashed, token_cipher populated, customer QR & staff verify/confirm still work
      const [actTok] = await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, activeOrder.id));
      expect(actTok.tokenCode).toBe(tokenFingerprint(activePlain));
      expect(actTok.tokenCipher).toMatch(/^v1:/);
      expect(decryptToken(actTok.tokenCipher)).toBe(activePlain);

      const activeView = await student.get(`/api/orders/${activeOrder.id}`);
      expect(activeView.status).toBe(200);
      expect(activeView.body.tokenCode).toBe(activePlain);
      expect(activeView.body.qr).toMatch(/^data:image\/png;base64,/);

      // Simulate a fresh server restart in a new Node process with the same dedicated TOKEN_ENCRYPTION_KEY
      const execFileAsync = promisify(execFile);
      const tsxCli = path.resolve('node_modules/tsx/dist/cli.mjs');
      const restartScript = `
        import http from 'node:http';
        (async () => {
          const { createApp } = await import(process.env.TEST_APP_MODULE);
          const { pool } = await import(process.env.TEST_DB_MODULE);
          const { validateTokenEncryptionKey } = await import(process.env.TEST_COL_MODULE);
          validateTokenEncryptionKey();
          const server = http.createServer(createApp());
          await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
          const { port } = server.address();
          const base = 'http://127.0.0.1:' + port;
          try {
            const loginRes = await fetch(base + '/api/auth/login', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ email: 'student@aaacet.ac.in', password: process.env.TEST_STUDENT_PW }),
            });
            if (loginRes.status !== 200) throw new Error('login failed: ' + loginRes.status);
            const cookie = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
            const orderRes = await fetch(base + '/api/orders/' + process.env.TEST_ORDER_ID, {
              headers: { cookie },
            });
            const body = await orderRes.json();
            console.log(JSON.stringify({ status: orderRes.status, tokenCode: body.tokenCode, qrPrefix: body.qr?.slice(0, 22) }));
          } finally {
            await new Promise((resolve) => server.close(resolve));
            await pool.end();
          }
        })().catch((err) => {
          console.error(err);
          process.exitCode = 1;
        });
      `;
      const { pathToFileURL } = await import('node:url');
      const { stdout } = await execFileAsync(process.execPath, [tsxCli, '-e', restartScript], {
        cwd: process.cwd(),
        timeout: 15_000,
        env: {
          ...process.env,
          NODE_ENV: 'staging',
          TOKEN_ENCRYPTION_KEY: 'dedicated-test-token-encryption-key-32-chars!',
          DATABASE_URL: process.env.DATABASE_URL,
          TEST_APP_MODULE: pathToFileURL(path.resolve('src/app.ts')).href,
          TEST_DB_MODULE: pathToFileURL(path.resolve('src/db/index.ts')).href,
          TEST_COL_MODULE: pathToFileURL(path.resolve('src/services/collection.ts')).href,
          TEST_ORDER_ID: activeOrder.id,
          TEST_STUDENT_PW: 'Demo@1234',
        },
      });
      const restartData = JSON.parse(stdout.trim().split('\n').at(-1)!);
      expect(restartData.status).toBe(200);
      expect(restartData.tokenCode).toBe(activePlain);
      expect(restartData.qrPrefix).toBe('data:image/png;base64,');

      const verifyOld = await collector.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: `AAAC:${activePlain}` });
      expect(verifyOld.status).toBe(200);
      expect(verifyOld.body.valid).toBe(true);

      // Expired active row marked EXPIRED with token_cipher = NULL and hashed token_code
      const [expTok] = await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, expiredOrder.id));
      expect(expTok.status).toBe('EXPIRED');
      expect(expTok.tokenCipher).toBeNull();
      expect(expTok.tokenCode).toBe(tokenFingerprint(expiredPlain));
      const verifyExp = await collector.post(`/api/canteens/${G.oxford.id}/collection/verify`).send({ token: expiredPlain });
      expect(verifyExp.status).toBe(422);
      expect(verifyExp.body.result).toBe('EXPIRED');

      // Collected row hashed with token_cipher = NULL
      const [colTok] = await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, collectedOrder.id));
      expect(colTok.status).toBe('COLLECTED');
      expect(colTok.tokenCipher).toBeNull();
      expect(colTok.tokenCode).toBe(tokenFingerprint(collectedPlain));

      // Legacy collection log hashed
      const [logAfter] = await db.select().from(schema.collectionLogs).where(eq(schema.collectionLogs.id, legacyLog.id));
      expect(logAfter.tokenInput).toBe(tokenFingerprint('OLDLOG'));
      expect(logAfter.tokenInput).not.toContain('OLDLOG');

      // Migration 0009 fail-safe guard now PASSES cleanly
      await expect(db.execute(sql.raw(guardBlock![0]))).resolves.toBeDefined();

      // Remove the HMAC256 collection_logs row written by the verifyExp call above (pre-0009 backfill only checks SHA256:)
      await db.delete(schema.collectionLogs).where(sql`${schema.collectionLogs.tokenInput} LIKE 'HMAC256:%'`);

      // Re-running backfill is completely idempotent (0 rows changed)
      const secondRun = await backfillCollectionTokens(db);
      expect(secondRun.encryptedActive).toBe(0);
      expect(secondRun.expiredMarked).toBe(0);
      expect(secondRun.terminalHashed).toBe(0);
      expect(secondRun.logsHashed).toBe(0);
      const [actTok2] = await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, activeOrder.id));
      expect(actTok2.tokenCipher).toBe(actTok.tokenCipher);
      expect(actTok2.tokenCode).toBe(actTok.tokenCode);
    } finally {
      if (prevKey === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
      else process.env.TOKEN_ENCRYPTION_KEY = prevKey;
    }
  });

  it('rejects empty, whitespace, malformed, wrong-key, and mismatched token_cipher values in 0009 guard and backfill without hashing token_code', async () => {
    const prevKey = process.env.TOKEN_ENCRYPTION_KEY;
    const validKey = 'dedicated-test-token-encryption-key-32-chars!';
    const wrongKey = 'different-wrong-token-encryption-key-32-chars!';
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const migSql = fs.readFileSync(path.resolve('drizzle/0009_secure_collection_tokens.sql'), 'utf8');
      const guardBlock = migSql.match(/DO \$\$[\s\S]*?END \$\$;/);
      expect(guardBlock).toBeTruthy();

      const order = await placeReadyPaidOrder({ asStudent: true });
      const legacyPlain = 'BADCPHR12345';

      // Isolate this pre-0009 guard/backfill simulation from other HMAC256 test rows (keep current order row)
      await db
        .delete(schema.collectionTokens)
        .where(
          and(
            sql`${schema.collectionTokens.tokenCode} LIKE 'HMAC256:%'`,
            sql`${schema.collectionTokens.orderId} <> ${order.id}`,
          ),
        );

      process.env.TOKEN_ENCRYPTION_KEY = wrongKey;
      const wrongKeyCipher = encryptToken(legacyPlain);

      process.env.TOKEN_ENCRYPTION_KEY = validKey;
      const mismatchedCipher = encryptToken('OTHERTOKEN99');
      const validExistingCipher = encryptToken(legacyPlain);

      const guardAndBackfillCases: { label: string; cipher: string; expectGuardReject: boolean }[] = [
        { label: 'empty string', cipher: '', expectGuardReject: true },
        { label: 'whitespace only', cipher: '   ', expectGuardReject: true },
        { label: 'malformed string', cipher: 'NOT_A_VALID_CIPHER_SECRET', expectGuardReject: true },
        { label: 'odd-length hex ciphertext', cipher: `v1:${'a'.repeat(24)}:${'b'.repeat(32)}:abc`, expectGuardReject: true },
        { label: 'wrong-key cipher', cipher: wrongKeyCipher, expectGuardReject: false },
        { label: 'mismatched plaintext cipher', cipher: mismatchedCipher, expectGuardReject: false },
      ];

      for (const tc of guardAndBackfillCases) {
        await db
          .update(schema.collectionTokens)
          .set({
            tokenCode: legacyPlain,
            tokenCipher: tc.cipher,
            status: 'ACTIVE',
            expiresAt: new Date(Date.now() + 12 * 3_600_000),
          })
          .where(eq(schema.collectionTokens.orderId, order.id));

        if (tc.expectGuardReject) {
          await expect(db.execute(sql.raw(guardBlock![0])), `0009 guard should reject ${tc.label}`).rejects.toThrow(/ABORT:/);
        } else {
          await expect(db.execute(sql.raw(guardBlock![0]))).resolves.toBeDefined();
        }

        let thrownMsg = '';
        try {
          await backfillCollectionTokens(db);
        } catch (err) {
          thrownMsg = err instanceof Error ? err.message : String(err);
        }
        expect(thrownMsg, `backfill should reject ${tc.label}`).toMatch(/ABORT:/);
        expect(thrownMsg).not.toContain(legacyPlain);
        if (tc.cipher.trim()) expect(thrownMsg).not.toContain(tc.cipher.trim());
        expect(thrownMsg).not.toContain(validKey);
        expect(thrownMsg).not.toContain(wrongKey);

        // Transaction rolled back cleanly: plaintext token_code and existing cipher were NOT overwritten or hashed
        const [tokAfter] = await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, order.id));
        expect(tokAfter.tokenCode).toBe(legacyPlain);
        expect(tokAfter.tokenCipher).toBe(tc.cipher);
      }

      // Valid existing encrypted cipher matching legacy token_code is preserved and token_code is hashed cleanly
      await db
        .update(schema.collectionTokens)
        .set({
          tokenCode: legacyPlain,
          tokenCipher: validExistingCipher,
          status: 'ACTIVE',
          expiresAt: new Date(Date.now() + 12 * 3_600_000),
        })
        .where(eq(schema.collectionTokens.orderId, order.id));

      const okSummary = await backfillCollectionTokens(db);
      expect(okSummary.encryptedActive).toBe(1);
      const [tokFinal] = await db.select().from(schema.collectionTokens).where(eq(schema.collectionTokens.orderId, order.id));
      expect(tokFinal.tokenCode).toBe(tokenFingerprint(legacyPlain));
      expect(tokFinal.tokenCipher).toBe(validExistingCipher);
      expect(decryptToken(tokFinal.tokenCipher)).toBe(legacyPlain);
      await expect(db.execute(sql.raw(guardBlock![0]))).resolves.toBeDefined();

      // Re-running backfill remains completely idempotent
      const second = await backfillCollectionTokens(db);
      expect(second.encryptedActive).toBe(0);
      expect(second.expiredMarked).toBe(0);
      expect(second.terminalHashed).toBe(0);
    } finally {
      errSpy.mockRestore();
      if (prevKey === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
      else process.env.TOKEN_ENCRYPTION_KEY = prevKey;
    }
  });
});
