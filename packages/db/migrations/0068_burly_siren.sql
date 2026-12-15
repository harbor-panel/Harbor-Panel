ALTER TABLE "databases" ADD COLUMN "shared_network" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "import_sessions" ADD COLUMN "db_login" jsonb;