ALTER TYPE "public"."payment_status" ADD VALUE IF NOT EXISTS 'REFUND_REQUIRED';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payment_gateway_ref_unique" ON "payments" USING btree ("gateway_ref") WHERE "payments"."gateway_ref" IS NOT NULL;
