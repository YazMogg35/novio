ALTER TABLE "oauth_clients" ADD COLUMN "last_used_at" timestamp with time zone;--> statement-breakpoint
-- Applications registered before this column may be in use: none of them is purged as "never used".
UPDATE "oauth_clients" SET "last_used_at" = now();
