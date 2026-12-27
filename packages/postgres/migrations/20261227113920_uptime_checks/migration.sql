ALTER TYPE "alert_metric" ADD VALUE 'down';--> statement-breakpoint
CREATE TABLE "uptime_check" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"project_id" uuid NOT NULL,
	"url" text NOT NULL,
	"interval_minutes" integer NOT NULL,
	"next_check_at" timestamp with time zone DEFAULT now() NOT NULL,
	"down_since" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uptime_check_project_id_url_unique" UNIQUE("project_id","url")
);
--> statement-breakpoint
CREATE TABLE "uptime_result" (
	"check_id" uuid,
	"checked_at" timestamp with time zone,
	"up" boolean NOT NULL,
	"status_code" integer,
	"duration_ms" double precision,
	"error" text,
	CONSTRAINT "uptime_result_pkey" PRIMARY KEY("check_id","checked_at")
);
--> statement-breakpoint
ALTER TABLE "alert_incident" ADD COLUMN "check_id" uuid;--> statement-breakpoint
DROP INDEX "alert_incident_open";--> statement-breakpoint
CREATE UNIQUE INDEX "alert_incident_open" ON "alert_incident" ("rule_id","project_id") WHERE "ended_at" is null and "check_id" is null;--> statement-breakpoint
CREATE INDEX "alert_incident_check_id_index" ON "alert_incident" ("check_id");--> statement-breakpoint
CREATE UNIQUE INDEX "alert_incident_open_check" ON "alert_incident" ("rule_id","check_id") WHERE "ended_at" is null;--> statement-breakpoint
CREATE INDEX "uptime_check_next_check_at_index" ON "uptime_check" ("next_check_at");--> statement-breakpoint
ALTER TABLE "alert_incident" ADD CONSTRAINT "alert_incident_check_id_uptime_check_id_fkey" FOREIGN KEY ("check_id") REFERENCES "uptime_check"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "uptime_check" ADD CONSTRAINT "uptime_check_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "uptime_check" ADD CONSTRAINT "uptime_check_created_by_user_id_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "uptime_result" ADD CONSTRAINT "uptime_result_check_id_uptime_check_id_fkey" FOREIGN KEY ("check_id") REFERENCES "uptime_check"("id") ON DELETE CASCADE;