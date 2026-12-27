CREATE TYPE "alert_event" AS ENUM('firing', 'recovered');--> statement-breakpoint
CREATE TYPE "destination_kind" AS ENUM('everyone', 'webhook', 'email');--> statement-breakpoint
CREATE TABLE "alert_notice" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"incident_id" uuid NOT NULL,
	"event" "alert_event" NOT NULL,
	"notice" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alert_notice_incident_id_event_unique" UNIQUE("incident_id","event")
);
--> statement-breakpoint
CREATE TABLE "alert_rule_destination" (
	"rule_id" uuid,
	"destination_id" uuid,
	CONSTRAINT "alert_rule_destination_pkey" PRIMARY KEY("rule_id","destination_id")
);
--> statement-breakpoint
CREATE TABLE "delivery" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"alert_notice_id" uuid,
	"usage_notice_id" uuid,
	"destination_id" uuid NOT NULL,
	"user_id" uuid,
	"status" "delivery_status" DEFAULT 'pending'::"delivery_status" NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_of_one_notice" CHECK (num_nonnulls("alert_notice_id", "usage_notice_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "destination" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"organization_id" uuid NOT NULL,
	"kind" "destination_kind" NOT NULL,
	"name" text,
	"target" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_limit_destination" (
	"organization_id" uuid,
	"destination_id" uuid,
	CONSTRAINT "usage_limit_destination_pkey" PRIMARY KEY("organization_id","destination_id")
);
--> statement-breakpoint
DROP TABLE "notification_delivery";--> statement-breakpoint
DROP INDEX "alert_incident_rule_id_started_at_index";--> statement-breakpoint
DROP INDEX "usage_notice_status_next_attempt_at_index";--> statement-breakpoint
ALTER TABLE "alert_incident" ADD COLUMN "project_id" uuid;--> statement-breakpoint
UPDATE "alert_incident" SET "project_id" = "alert_rule"."project_id" FROM "alert_rule" WHERE "alert_rule"."id" = "alert_incident"."rule_id";--> statement-breakpoint
ALTER TABLE "alert_incident" ALTER COLUMN "project_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "alert_rule" ADD COLUMN "organization_id" uuid;--> statement-breakpoint
UPDATE "alert_rule" SET "organization_id" = "project"."organization_id" FROM "project" WHERE "project"."id" = "alert_rule"."project_id";--> statement-breakpoint
ALTER TABLE "alert_rule" ALTER COLUMN "organization_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "organization_member" ADD COLUMN "alert_emails" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- Every address that a rule or limit had typed in becomes a destination that the organization shares
INSERT INTO "destination" ("organization_id", "kind") SELECT "id", 'everyone' FROM "organization";--> statement-breakpoint
INSERT INTO "destination" ("organization_id", "kind", "name", "target")
SELECT "organization_id", "channel"::text::"destination_kind", CASE WHEN "channel" = 'webhook' THEN split_part(split_part("target", '://', 2), '/', 1) END, "target"
FROM (SELECT "organization_id", "channel", "target" FROM "alert_rule" UNION SELECT "organization_id", "channel", "target" FROM "usage_limit" WHERE "channel" IS NOT NULL AND "target" IS NOT NULL) AS "typed";--> statement-breakpoint
INSERT INTO "alert_rule_destination" ("rule_id", "destination_id")
SELECT "alert_rule"."id", "destination"."id" FROM "alert_rule" JOIN "destination" ON "destination"."organization_id" = "alert_rule"."organization_id" AND "destination"."kind"::text = "alert_rule"."channel"::text AND "destination"."target" = "alert_rule"."target";--> statement-breakpoint
INSERT INTO "usage_limit_destination" ("organization_id", "destination_id")
SELECT "usage_limit"."organization_id", "destination"."id" FROM "usage_limit" JOIN "destination" ON "destination"."organization_id" = "usage_limit"."organization_id" AND "destination"."kind"::text = "usage_limit"."channel"::text AND "destination"."target" = "usage_limit"."target";--> statement-breakpoint
ALTER TABLE "alert_rule" DROP COLUMN "channel";--> statement-breakpoint
ALTER TABLE "alert_rule" DROP COLUMN "target";--> statement-breakpoint
ALTER TABLE "usage_limit" DROP COLUMN "channel";--> statement-breakpoint
ALTER TABLE "usage_limit" DROP COLUMN "target";--> statement-breakpoint
ALTER TABLE "usage_notice" DROP COLUMN "status";--> statement-breakpoint
ALTER TABLE "usage_notice" DROP COLUMN "attempts";--> statement-breakpoint
ALTER TABLE "usage_notice" DROP COLUMN "next_attempt_at";--> statement-breakpoint
ALTER TABLE "usage_notice" DROP COLUMN "last_error";--> statement-breakpoint
ALTER TABLE "usage_notice" DROP COLUMN "sent_at";--> statement-breakpoint
ALTER TABLE "alert_rule" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
DROP INDEX "alert_incident_open";--> statement-breakpoint
CREATE UNIQUE INDEX "alert_incident_open" ON "alert_incident" ("rule_id","project_id") WHERE "ended_at" is null;--> statement-breakpoint
CREATE INDEX "alert_incident_rule_id_project_id_started_at_index" ON "alert_incident" ("rule_id","project_id","started_at");--> statement-breakpoint
CREATE INDEX "alert_incident_project_id_index" ON "alert_incident" ("project_id");--> statement-breakpoint
CREATE INDEX "alert_rule_organization_id_index" ON "alert_rule" ("organization_id");--> statement-breakpoint
CREATE INDEX "alert_rule_destination_destination_id_index" ON "alert_rule_destination" ("destination_id");--> statement-breakpoint
CREATE INDEX "delivery_status_next_attempt_at_index" ON "delivery" ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "delivery_alert_notice_id_index" ON "delivery" ("alert_notice_id");--> statement-breakpoint
CREATE INDEX "delivery_usage_notice_id_index" ON "delivery" ("usage_notice_id");--> statement-breakpoint
CREATE INDEX "delivery_destination_id_index" ON "delivery" ("destination_id");--> statement-breakpoint
CREATE INDEX "delivery_user_id_index" ON "delivery" ("user_id");--> statement-breakpoint
CREATE INDEX "destination_organization_id_index" ON "destination" ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "destination_everyone" ON "destination" ("organization_id") WHERE "kind" = 'everyone';--> statement-breakpoint
CREATE INDEX "usage_limit_destination_destination_id_index" ON "usage_limit_destination" ("destination_id");--> statement-breakpoint
ALTER TABLE "alert_incident" ADD CONSTRAINT "alert_incident_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_notice" ADD CONSTRAINT "alert_notice_incident_id_alert_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "alert_incident"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_rule" ADD CONSTRAINT "alert_rule_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_rule_destination" ADD CONSTRAINT "alert_rule_destination_rule_id_alert_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "alert_rule"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_rule_destination" ADD CONSTRAINT "alert_rule_destination_destination_id_destination_id_fkey" FOREIGN KEY ("destination_id") REFERENCES "destination"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "delivery" ADD CONSTRAINT "delivery_alert_notice_id_alert_notice_id_fkey" FOREIGN KEY ("alert_notice_id") REFERENCES "alert_notice"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "delivery" ADD CONSTRAINT "delivery_usage_notice_id_usage_notice_id_fkey" FOREIGN KEY ("usage_notice_id") REFERENCES "usage_notice"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "delivery" ADD CONSTRAINT "delivery_destination_id_destination_id_fkey" FOREIGN KEY ("destination_id") REFERENCES "destination"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "delivery" ADD CONSTRAINT "delivery_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "destination" ADD CONSTRAINT "destination_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "destination" ADD CONSTRAINT "destination_created_by_user_id_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "usage_limit_destination" ADD CONSTRAINT "usage_limit_destination_ZfcO7GDRU0RW_fkey" FOREIGN KEY ("organization_id") REFERENCES "usage_limit"("organization_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "usage_limit_destination" ADD CONSTRAINT "usage_limit_destination_destination_id_destination_id_fkey" FOREIGN KEY ("destination_id") REFERENCES "destination"("id") ON DELETE CASCADE;--> statement-breakpoint
DROP TYPE "alert_channel";--> statement-breakpoint
DROP TYPE "notification_event";