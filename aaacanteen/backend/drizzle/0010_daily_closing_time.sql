ALTER TABLE "canteens" ADD COLUMN IF NOT EXISTS "regular_opening_time" text DEFAULT '08:30' NOT NULL;--> statement-breakpoint
ALTER TABLE "canteens" ADD COLUMN IF NOT EXISTS "regular_closing_time" text DEFAULT '17:00' NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "canteen_daily_hours" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"canteen_id" uuid NOT NULL,
	"schedule_date" date NOT NULL,
	"opening_time" text NOT NULL,
	"closing_time" text NOT NULL,
	"updated_by_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'canteens_regular_opening_time_fmt') THEN
		ALTER TABLE "canteens" ADD CONSTRAINT "canteens_regular_opening_time_fmt" CHECK ("regular_opening_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'canteens_regular_closing_time_fmt') THEN
		ALTER TABLE "canteens" ADD CONSTRAINT "canteens_regular_closing_time_fmt" CHECK ("regular_closing_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'canteens_regular_hours_order') THEN
		ALTER TABLE "canteens" ADD CONSTRAINT "canteens_regular_hours_order" CHECK ("regular_opening_time" < "regular_closing_time");
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'canteen_daily_hours_canteen_id_canteens_id_fk') THEN
		ALTER TABLE "canteen_daily_hours" ADD CONSTRAINT "canteen_daily_hours_canteen_id_canteens_id_fk" FOREIGN KEY ("canteen_id") REFERENCES "public"."canteens"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'canteen_daily_hours_updated_by_id_users_id_fk') THEN
		ALTER TABLE "canteen_daily_hours" ADD CONSTRAINT "canteen_daily_hours_updated_by_id_users_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cdh_opening_time_fmt') THEN
		ALTER TABLE "canteen_daily_hours" ADD CONSTRAINT "cdh_opening_time_fmt" CHECK ("opening_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cdh_closing_time_fmt') THEN
		ALTER TABLE "canteen_daily_hours" ADD CONSTRAINT "cdh_closing_time_fmt" CHECK ("closing_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cdh_hours_order') THEN
		ALTER TABLE "canteen_daily_hours" ADD CONSTRAINT "cdh_hours_order" CHECK ("opening_time" < "closing_time");
	END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "canteen_daily_hours_canteen_date" ON "canteen_daily_hours" USING btree ("canteen_id","schedule_date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "canteen_daily_hours_date" ON "canteen_daily_hours" USING btree ("schedule_date");
