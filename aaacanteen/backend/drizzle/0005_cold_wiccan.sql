CREATE TYPE "public"."order_stock_reservation_status" AS ENUM('ACTIVE', 'COMMITTED', 'RELEASED');--> statement-breakpoint
CREATE TABLE "order_stock_reservation_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reservation_id" uuid NOT NULL,
	"food_item_id" uuid,
	"ingredient_id" uuid,
	"quantity" numeric(12, 3) NOT NULL,
	CONSTRAINT "order_stock_reservation_item_resource_check" CHECK (("order_stock_reservation_items"."food_item_id" IS NOT NULL AND "order_stock_reservation_items"."ingredient_id" IS NULL)
      OR ("order_stock_reservation_items"."food_item_id" IS NULL AND "order_stock_reservation_items"."ingredient_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "order_stock_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"canteen_id" uuid NOT NULL,
	"status" "order_stock_reservation_status" DEFAULT 'ACTIVE' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_stock_reservations_order_id_unique" UNIQUE("order_id")
);
--> statement-breakpoint
ALTER TABLE "order_stock_reservation_items" ADD CONSTRAINT "order_stock_reservation_items_reservation_id_order_stock_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."order_stock_reservations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_stock_reservation_items" ADD CONSTRAINT "order_stock_reservation_items_food_item_id_food_items_id_fk" FOREIGN KEY ("food_item_id") REFERENCES "public"."food_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_stock_reservation_items" ADD CONSTRAINT "order_stock_reservation_items_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_stock_reservations" ADD CONSTRAINT "order_stock_reservations_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_stock_reservations" ADD CONSTRAINT "order_stock_reservations_canteen_id_canteens_id_fk" FOREIGN KEY ("canteen_id") REFERENCES "public"."canteens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "order_stock_reservation_food_unique" ON "order_stock_reservation_items" USING btree ("reservation_id","food_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "order_stock_reservation_ingredient_unique" ON "order_stock_reservation_items" USING btree ("reservation_id","ingredient_id");--> statement-breakpoint
CREATE INDEX "order_stock_reservation_expiry" ON "order_stock_reservations" USING btree ("status","expires_at");