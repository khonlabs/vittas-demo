ALTER TYPE "alert_event" ADD VALUE 'newIssues';--> statement-breakpoint
CREATE TABLE "alert_issue" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"rule_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"notice_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- What a rule about new errors had not told yet waits for its next message: what came after the first message of an
-- incident, and what is in messages that did not arrive
INSERT INTO "alert_issue" ("rule_id", "issue_id")
SELECT DISTINCT "alert_rule"."id", "issue"."id"
FROM "alert_rule"
JOIN "alert_incident" ON "alert_incident"."rule_id" = "alert_rule"."id"
JOIN "issue" ON "issue"."project_id" = "alert_incident"."project_id"
	AND "issue"."kind" = 'error'
	AND ("alert_rule"."environment" IS NULL OR "alert_rule"."environment" = "issue"."environment")
	AND ("alert_rule"."route_id" IS NULL OR "alert_rule"."route_id" = "issue"."route_id")
	AND coalesce("issue"."reopened_at", "issue"."first_seen_at") >= "started_at" - "window_minutes" * interval '1 minute'
WHERE "metric" = 'newError' AND "enabled"
	AND ("ended_at" IS NULL OR EXISTS (
		SELECT FROM "alert_notice" JOIN "delivery" ON "alert_notice_id" = "alert_notice"."id"
		WHERE "incident_id" = "alert_incident"."id" AND "delivery"."status" = 'pending'
	))
	AND NOT EXISTS (
		SELECT FROM "alert_incident" AS "told"
		JOIN "alert_notice" ON "incident_id" = "told"."id"
		JOIN "delivery" ON "alert_notice_id" = "alert_notice"."id"
		WHERE "told"."rule_id" = "alert_rule"."id" AND "told"."project_id" = "issue"."project_id"
			AND "told"."started_at" >= "alert_incident"."started_at" AND "delivery"."status" = 'sent'
			AND "notice" -> 'errors' @> jsonb_build_array(jsonb_build_object('fingerprint', "issue"."fingerprint"))
	);--> statement-breakpoint
-- A new error is no longer an incident that opens and closes. The rules about them stay, and tell about each one from now on.
DELETE FROM "alert_incident" USING "alert_rule" WHERE "alert_rule"."id" = "alert_incident"."rule_id" AND "metric" = 'newError';--> statement-breakpoint
ALTER TABLE "alert_notice" ADD COLUMN "rule_id" uuid;--> statement-breakpoint
ALTER TABLE "alert_notice" ADD COLUMN "project_id" uuid;--> statement-breakpoint
UPDATE "alert_notice" SET
	"rule_id" = "alert_incident"."rule_id",
	"project_id" = "alert_incident"."project_id",
	"notice" = jsonb_set("notice", '{rule}', jsonb_build_object(
		'name', "notice" #> '{rule,name}',
		'route', "notice" #> '{rule,route}',
		'condition', CASE "notice" #>> '{rule,metric}'
			WHEN 'down' THEN '{"metric": "down"}'
			ELSE ("notice" -> 'rule') - 'name' - 'route'
		END
	))
FROM "alert_incident" WHERE "alert_incident"."id" = "incident_id";--> statement-breakpoint
ALTER TABLE "alert_notice" ALTER COLUMN "rule_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "alert_notice" ALTER COLUMN "project_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "alert_rule" ADD COLUMN "condition" jsonb;--> statement-breakpoint
-- As text, because an old installation adds the value 'down' in the same transaction, and can't use it before that ends
UPDATE "alert_rule" SET "condition" = CASE "metric"::text
	WHEN 'newError' THEN jsonb_build_object('metric', 'newIssue', 'environment', "environment", 'routeId', "route_id", 'kinds', '["error"]'::jsonb)
	WHEN 'down' THEN '{"metric": "down"}'
	ELSE jsonb_build_object('metric', "metric", 'environment', "environment", 'routeId', "route_id", 'threshold', "threshold", 'windowMinutes', "window_minutes")
END;--> statement-breakpoint
ALTER TABLE "alert_rule" ALTER COLUMN "condition" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "alert_rule" DROP COLUMN "metric";--> statement-breakpoint
ALTER TABLE "alert_rule" DROP COLUMN "route_id";--> statement-breakpoint
ALTER TABLE "alert_rule" DROP COLUMN "threshold";--> statement-breakpoint
ALTER TABLE "alert_rule" DROP COLUMN "window_minutes";--> statement-breakpoint
ALTER TABLE "alert_rule" DROP COLUMN "environment";--> statement-breakpoint
ALTER TABLE "alert_notice" ALTER COLUMN "incident_id" DROP NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "alert_issue_waiting" ON "alert_issue" ("rule_id","issue_id") WHERE "notice_id" is null;--> statement-breakpoint
CREATE INDEX "alert_issue_rule_id_created_at_index" ON "alert_issue" ("rule_id","created_at");--> statement-breakpoint
CREATE INDEX "alert_issue_issue_id_index" ON "alert_issue" ("issue_id");--> statement-breakpoint
CREATE INDEX "alert_issue_notice_id_index" ON "alert_issue" ("notice_id");--> statement-breakpoint
CREATE INDEX "alert_notice_rule_id_project_id_created_at_index" ON "alert_notice" ("rule_id","project_id","created_at");--> statement-breakpoint
CREATE INDEX "alert_notice_project_id_index" ON "alert_notice" ("project_id");--> statement-breakpoint
ALTER TABLE "alert_issue" ADD CONSTRAINT "alert_issue_rule_id_alert_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "alert_rule"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_issue" ADD CONSTRAINT "alert_issue_issue_id_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issue"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_issue" ADD CONSTRAINT "alert_issue_notice_id_alert_notice_id_fkey" FOREIGN KEY ("notice_id") REFERENCES "alert_notice"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_notice" ADD CONSTRAINT "alert_notice_rule_id_alert_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "alert_rule"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_notice" ADD CONSTRAINT "alert_notice_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
DROP TYPE "alert_metric";