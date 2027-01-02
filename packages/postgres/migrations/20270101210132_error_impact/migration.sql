CREATE TYPE "error_impact" AS ENUM('background', 'handled', 'unknown', 'failed', 'uncaught');--> statement-breakpoint
ALTER TABLE "issue" ADD COLUMN "impact" "error_impact";--> statement-breakpoint
-- Nobody kept what older errors did, so they stay where they were until they are resolved
UPDATE "issue" SET "impact" = 'unknown' WHERE "kind" = 'error';
--> statement-breakpoint
-- Links that people shared before show the same as new ones
UPDATE "share_link" SET "content" = jsonb_set("content", '{detail,group,impact}', '"unknown"') WHERE "content" ->> 'kind' = 'error';
--> statement-breakpoint
UPDATE "share_link" SET "content" = jsonb_set("content", '{issue,impact}', CASE WHEN "content" -> 'issue' ->> 'kind' = 'error' THEN '"unknown"'::jsonb ELSE 'null'::jsonb END) WHERE "content" ->> 'kind' = 'issue';
