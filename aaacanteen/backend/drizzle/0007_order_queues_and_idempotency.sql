CREATE TABLE IF NOT EXISTS "canteen_daily_queues" (
	"canteen_id" uuid NOT NULL,
	"queue_date" date NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "canteen_daily_queues_canteen_id_queue_date_pk" PRIMARY KEY("canteen_id","queue_date")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "order_idempotency" (
	"idempotency_key" text PRIMARY KEY NOT NULL,
	"request_hash" text NOT NULL,
	"order_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_idempotency_order_id_unique" UNIQUE("order_id")
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "queue_date" date;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "queue_number" integer;
--> statement-breakpoint
UPDATE "orders"
SET "queue_date" = ("placed_at" AT TIME ZONE 'Asia/Kolkata')::date
WHERE "queue_date" IS NULL;
--> statement-breakpoint
WITH existing_max AS (
	SELECT "canteen_id", "queue_date", COALESCE(MAX("queue_number"), 0) AS max_num
	FROM "orders"
	GROUP BY "canteen_id", "queue_date"
),
numbered AS (
	SELECT
		o."id",
		em.max_num + ROW_NUMBER() OVER (PARTITION BY o."canteen_id", o."queue_date" ORDER BY o."placed_at", o."id") AS new_num
	FROM "orders" o
	JOIN existing_max em ON em."canteen_id" = o."canteen_id" AND em."queue_date" = o."queue_date"
	WHERE o."queue_number" IS NULL
)
UPDATE "orders" o
SET "queue_number" = n.new_num
FROM numbered n
WHERE o."id" = n."id";
--> statement-breakpoint
INSERT INTO "canteen_daily_queues" ("canteen_id", "queue_date", "last_number")
SELECT "canteen_id", "queue_date", MAX("queue_number")
FROM "orders"
GROUP BY "canteen_id", "queue_date"
ON CONFLICT ("canteen_id", "queue_date")
DO UPDATE SET "last_number" = GREATEST("canteen_daily_queues"."last_number", EXCLUDED."last_number");
--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "queue_date" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "queue_number" SET NOT NULL;
--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'canteen_daily_queues_canteen_id_canteens_id_fk') THEN
		ALTER TABLE "canteen_daily_queues" ADD CONSTRAINT "canteen_daily_queues_canteen_id_canteens_id_fk" FOREIGN KEY ("canteen_id") REFERENCES "public"."canteens"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'order_idempotency_order_id_orders_id_fk') THEN
		ALTER TABLE "order_idempotency" ADD CONSTRAINT "order_idempotency_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "order_canteen_queue" ON "orders" USING btree ("canteen_id","queue_date","queue_number");
