CREATE TABLE "order_stock_reservation_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reservation_item_id" uuid NOT NULL,
	"inventory_batch_id" uuid NOT NULL,
	"quantity" numeric(12, 3) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_stock_reservation_batch_quantity_check" CHECK ("order_stock_reservation_batches"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "order_stock_reservation_batches" ADD CONSTRAINT "order_stock_reservation_batches_reservation_item_id_order_stock_reservation_items_id_fk" FOREIGN KEY ("reservation_item_id") REFERENCES "public"."order_stock_reservation_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_stock_reservation_batches" ADD CONSTRAINT "order_stock_reservation_batches_inventory_batch_id_inventory_batches_id_fk" FOREIGN KEY ("inventory_batch_id") REFERENCES "public"."inventory_batches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reservation_batch_item_idx" ON "order_stock_reservation_batches" USING btree ("reservation_item_id");--> statement-breakpoint
CREATE INDEX "reservation_batch_inventory_idx" ON "order_stock_reservation_batches" USING btree ("inventory_batch_id");