CREATE TABLE IF NOT EXISTS "canteen_daily_queues" (
  "canteen_id" uuid NOT NULL,
  "queue_date" date NOT NULL,
  "last_number" integer DEFAULT 0 NOT NULL,
  CONSTRAINT "canteen_daily_queues_canteen_id_queue_date_pk" PRIMARY KEY("canteen_id","queue_date")
);
--> statement-breakpoint
ALTER TABLE "canteen_daily_queues" ADD CONSTRAINT "canteen_daily_queues_canteen_id_canteens_id_fk" FOREIGN KEY ("canteen_id") REFERENCES "public"."canteens"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "order_idempotency" (
  "idempotency_key" text PRIMARY KEY NOT NULL,
  "request_hash" text NOT NULL,
  "order_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "order_idempotency_order_id_unique" UNIQUE("order_id")
);
--> statement-breakpoint
ALTER TABLE "order_idempotency" ADD CONSTRAINT "order_idempotency_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "queue_date" date;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "queue_number" integer;
--> statement-breakpoint
UPDATE "orders" SET "queue_date" = (placed_at AT TIME ZONE 'Asia/Kolkata')::date, "queue_number" = 0 WHERE "queue_date" IS NULL;
--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "queue_date" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "queue_number" SET NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "order_canteen_queue" ON "orders" USING btree ("canteen_id","queue_date","queue_number");