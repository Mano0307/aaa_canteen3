import 'dotenv/config';
import { sql } from 'drizzle-orm';
import { db as defaultDb, pool } from '../src/db/index.js';
import {
  decryptToken,
  encryptToken,
  normaliseToken,
  tokenFingerprint,
  validateTokenEncryptionKey,
} from '../src/services/collection.js';

export interface BackfillSummary {
  encryptedActive: number;
  expiredMarked: number;
  terminalHashed: number;
  logsHashed: number;
  skippedAlreadyHashed: number;
}

/**
 * Safely backfills legacy plaintext collection tokens in an idempotent transaction:
 * 1. Ensures additive columns (token_cipher, expires_at) exist without touching existing data.
 * 2. Sets expires_at = created_at + 24h for rows where expires_at IS NULL.
 * 3. Encrypts ACTIVE unexpired plaintext tokens into token_cipher (AES-256-GCM) BEFORE hashing token_code.
 * 4. Marks ACTIVE tokens past 24h expiry as EXPIRED with token_cipher = NULL and hashes token_code.
 * 5. Hashes COLLECTED/CANCELLED/EXPIRED plaintext tokens with token_cipher = NULL.
 * 6. Hashes plaintext collection_logs.token_input values with SHA-256.
 *
 * Never logs or returns plaintext tokens, ciphers, or fingerprints.
 */
export async function backfillCollectionTokens(database: typeof defaultDb = defaultDb): Promise<BackfillSummary> {
  validateTokenEncryptionKey({ requireDedicated: true });

  // Safe outside transaction: ensures enum value exists before marking expired rows.
  await database.execute(sql`ALTER TYPE "public"."collection_result" ADD VALUE IF NOT EXISTS 'EXPIRED'`);

  return database.transaction(async (tx) => {
    await tx.execute(sql`ALTER TABLE "collection_tokens" ADD COLUMN IF NOT EXISTS "token_cipher" text`);
    await tx.execute(sql`ALTER TABLE "collection_tokens" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone`);
    await tx.execute(sql`
      UPDATE "collection_tokens"
      SET "expires_at" = "created_at" + interval '24 hours'
      WHERE "expires_at" IS NULL
    `);

    const countAlready = await tx.execute(sql`
      SELECT count(*)::int AS n FROM "collection_tokens" WHERE "token_code" LIKE 'SHA256:%'
    `);
    const skippedAlreadyHashed = Number((countAlready.rows[0] as { n: number })?.n ?? 0);

    const legacyTokens = await tx.execute(sql`
      SELECT "id", "token_code", "token_cipher", "status", "expires_at"
      FROM "collection_tokens"
      WHERE "token_code" NOT LIKE 'SHA256:%'
      FOR UPDATE
    `);

    const nowMs = Date.now();
    let encryptedActive = 0;
    let expiredMarked = 0;
    let terminalHashed = 0;

    for (const row of legacyTokens.rows as {
      id: string;
      token_code: string;
      token_cipher: string | null;
      status: string;
      expires_at: Date | string;
    }[]) {
      const normalized = normaliseToken(row.token_code);
      const fingerprint = tokenFingerprint(normalized);
      const expiresAtMs = new Date(row.expires_at).getTime();

      if (row.status === 'ACTIVE' && expiresAtMs > nowMs) {
        let cipher: string;
        if (row.token_cipher === null || row.token_cipher === undefined) {
          cipher = encryptToken(normalized);
        } else {
          if (row.token_cipher.trim() === '') {
            throw new Error(
              `ABORT: Active collection token row ${row.id} has empty token_cipher; refusing to hash legacy token_code.`,
            );
          }
          const decrypted = decryptToken(row.token_cipher);
          if (decrypted === null) {
            throw new Error(
              `ABORT: Active collection token row ${row.id} has malformed or undecryptable token_cipher; refusing to hash legacy token_code.`,
            );
          }
          if (normaliseToken(decrypted) !== normalized) {
            throw new Error(
              `ABORT: Active collection token row ${row.id} has token_cipher that does not match legacy token_code; refusing to hash legacy token_code.`,
            );
          }
          cipher = row.token_cipher;
        }
        await tx.execute(sql`
          UPDATE "collection_tokens"
          SET "token_cipher" = ${cipher},
              "token_code" = ${fingerprint}
          WHERE "id" = ${row.id} AND "token_code" NOT LIKE 'SHA256:%'
        `);
        encryptedActive += 1;
      } else if (row.status === 'ACTIVE') {
        await tx.execute(sql`
          UPDATE "collection_tokens"
          SET "status" = 'EXPIRED',
              "token_cipher" = NULL,
              "token_code" = ${fingerprint}
          WHERE "id" = ${row.id} AND "token_code" NOT LIKE 'SHA256:%'
        `);
        expiredMarked += 1;
      } else {
        await tx.execute(sql`
          UPDATE "collection_tokens"
          SET "token_cipher" = NULL,
              "token_code" = ${fingerprint}
          WHERE "id" = ${row.id} AND "token_code" NOT LIKE 'SHA256:%'
        `);
        terminalHashed += 1;
      }
    }

    const logRes = await tx.execute(sql`
      UPDATE "collection_logs"
      SET "token_input" = 'SHA256:' || encode(sha256(convert_to(upper(btrim("token_input")), 'UTF8')), 'hex')
      WHERE "token_input" NOT LIKE 'SHA256:%'
    `);
    const logsHashed = Number(logRes.rowCount ?? 0);

    return {
      encryptedActive,
      expiredMarked,
      terminalHashed,
      logsHashed,
      skippedAlreadyHashed,
    };
  });
}

if (process.argv[1]?.endsWith('backfill-collection-tokens.ts')) {
  try {
    const summary = await backfillCollectionTokens();
    console.log('Collection token backfill complete:', JSON.stringify(summary));
  } catch (err) {
    console.error('Collection token backfill failed:', err instanceof Error ? err.message : 'Unknown error');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
