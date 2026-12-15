ALTER TABLE "user_tours" DROP CONSTRAINT "user_tours_tour";--> statement-breakpoint
ALTER TABLE "servers" ALTER COLUMN "terminal_allowed" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "user_tours" ADD CONSTRAINT "user_tours_tour" CHECK ("user_tours"."tour" in ('user', 'admin', 'server'));