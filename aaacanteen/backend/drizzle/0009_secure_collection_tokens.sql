ALTER TYPE "public"."collection_result" ADD VALUE IF NOT EXISTS 'EXPIRED';--> statement-breakpoint
ALTER TABLE "collection_tokens" ADD COLUMN IF NOT EXISTS "token_cipher" text;--> statement-breakpoint
ALTER TABLE "collection_tokens" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;--> statement-breakpoint
UPDATE "collection_tokens"
SET "expires_at" = "created_at" + interval '24 hours'
WHERE "expires_at" IS NULL;--> statement-breakpoint
DO $$
DECLARE
  unencrypted_active_count integer;
BEGIN
  SELECT count(*)::int INTO unencrypted_active_count
  FROM "collection_tokens"
  WHERE "token_code" NOT LIKE 'SHA256:%'
    AND "status" = 'ACTIVE'
    AND "expires_at" > now()
    AND (
      "token_cipher" IS NULL
      OR btrim("token_cipher") = ''
      OR "token_cipher" !~ '^v1:[0-9a-fA-F]{24}:[0-9a-fA-F]{32}:([0-9a-fA-F]{2})+$'
    );
  IF unencrypted_active_count > 0 THEN
    RAISE EXCEPTION 'ABORT: % active unexpired collection token(s) have plaintext token_code and missing, empty, or malformed token_cipher. Run "npm run backfill-tokens" with TOKEN_ENCRYPTION_KEY set before running db:migrate.', unencrypted_active_count;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "collection_tokens" ALTER COLUMN "expires_at" SET DEFAULT now() + interval '24 hours';--> statement-breakpoint
ALTER TABLE "collection_tokens" ALTER COLUMN "expires_at" SET NOT NULL;--> statement-breakpoint
UPDATE "collection_tokens"
SET "token_code" = 'SHA256:' || encode(sha256(convert_to(upper(btrim("token_code")), 'UTF8')), 'hex')
WHERE "token_code" NOT LIKE 'SHA256:%';--> statement-breakpoint
UPDATE "collection_logs"
SET "token_input" = 'SHA256:' || encode(sha256(convert_to(upper(btrim("token_input")), 'UTF8')), 'hex')
WHERE "token_input" NOT LIKE 'SHA256:%';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "token_status_expires" ON "collection_tokens" USING btree ("status","expires_at");
