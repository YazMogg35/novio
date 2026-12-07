ALTER TABLE "users" ADD COLUMN "preferences" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "journal_date" date;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "system_role" text;--> statement-breakpoint
CREATE UNIQUE INDEX "pages_journal_day" ON "pages" USING btree ("workspace_id","owner_id","journal_date") WHERE journal_date IS NOT NULL AND deleted_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "pages_system_role" ON "pages" USING btree ("workspace_id","owner_id","system_role") WHERE system_role IS NOT NULL AND deleted_at IS NULL;