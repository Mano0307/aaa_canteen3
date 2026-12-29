CREATE TABLE "canteen_daily_queues" (
	"canteen_id" uuid NOT NULL,
	"queue_date" date NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "canteen_daily_queues_canteen_id_queue_date_pk" PRIMARY KEY("canteen_id","queue_date")
);
--> statement-breakpoint
CREATE TABLE "order_idempotency" (
	"idempotency_key" text PRIMARY KEY NOT NULL,
	"request_hash" text NOT NULL,
	"order_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_idempotency_order_id_unique" UNIQUE("order_id")
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "queue_date" date NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "queue_number" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "tracking_slug" text;--> statement-breakpoint
ALTER TABLE "canteen_daily_queues" ADD CONSTRAINT "canteen_daily_queues_canteen_id_canteens_id_fk" FOREIGN KEY ("canteen_id") REFERENCES "public"."canteens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_idempotency" ADD CONSTRAINT "order_idempotency_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "order_canteen_queue" ON "orders" USING btree ("canteen_id","queue_date","queue_number");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_tracking_slug_unique" UNIQUE("tracking_slug");