CREATE TABLE "server_database_hosts" (
	"server_id" integer NOT NULL,
	"host_id" integer NOT NULL,
	CONSTRAINT "server_database_hosts_server_id_host_id_pk" PRIMARY KEY("server_id","host_id")
);
--> statement-breakpoint
ALTER TABLE "user_tours" DROP CONSTRAINT "user_tours_tour";--> statement-breakpoint
ALTER TABLE "servers" ALTER COLUMN "terminal_allowed" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "allocations" ADD COLUMN "label" text;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "crash_acknowledged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "database_hosts_custom" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "alias" text;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "terminal_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "server_database_hosts" ADD CONSTRAINT "server_database_hosts_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "server_database_hosts" ADD CONSTRAINT "server_database_hosts_host_id_database_hosts_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."database_hosts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "server_database_hosts_host_idx" ON "server_database_hosts" USING btree ("host_id");--> statement-breakpoint
ALTER TABLE "user_tours" ADD CONSTRAINT "user_tours_tour" CHECK ("user_tours"."tour" in ('user', 'admin', 'server', 'admin-server'));