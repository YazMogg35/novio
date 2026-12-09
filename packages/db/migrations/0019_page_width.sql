ALTER TABLE "pages" ADD COLUMN "width" text;
--> statement-breakpoint
-- Pages already in full width keep it.
UPDATE "pages" SET "width" = 'full' WHERE "full_width";
