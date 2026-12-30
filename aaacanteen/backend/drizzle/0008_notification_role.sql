ALTER TABLE "notifications" ADD COLUMN "role" "role_code";--> statement-breakpoint
CREATE INDEX "notif_canteen_role" ON "notifications" USING btree ("canteen_id","role");