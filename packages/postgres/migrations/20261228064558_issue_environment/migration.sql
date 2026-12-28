ALTER TABLE "alert_rule" ADD COLUMN "environment" text;--> statement-breakpoint
ALTER TABLE "issue" ADD COLUMN "environment" text;--> statement-breakpoint
-- The suspect deploy says where it happened. Without one, the service most likely runs where it was deployed last.
UPDATE "issue" SET "environment" = coalesce(
	(SELECT "environment" FROM "deployment" WHERE "id" = "issue"."suspect_deployment_id"),
	(SELECT "environment" FROM "deployment" WHERE "project_id" = "issue"."project_id" AND "service" = "issue"."service" ORDER BY "deployed_at" DESC LIMIT 1),
	'default'
);--> statement-breakpoint
ALTER TABLE "issue" ALTER COLUMN "environment" SET NOT NULL;--> statement-breakpoint
-- These have another fingerprint in each environment from now on. The ones that still happen are found again as new issues, and nothing would ever change the old ones.
UPDATE "issue" SET "status" = 'resolved', "resolved_at" = now() WHERE "status" = 'open' AND "kind" IN ('error', 'repeated_query', 'slow_dependency');--> statement-breakpoint
-- Links that people shared before show the same as new ones
UPDATE "share_link" SET "content" = jsonb_set("content", '{issue,environment}', to_jsonb(coalesce(
	"content" #>> '{issue,suspectDeploy,environment}',
	(SELECT "environment" FROM "issue" WHERE "id"::text = "content" #>> '{issue,id}'),
	'default'
))) WHERE "content" ->> 'kind' = 'issue';--> statement-breakpoint
UPDATE "share_link" SET "content" = jsonb_set(
	jsonb_set("content", '{detail,group,environment}', coalesce("content" #> '{detail,occurrences,environments,0,value}', '"default"')) #- '{detail,occurrences,environments}',
	'{detail,elsewhere}',
	'[]'
) WHERE "content" ->> 'kind' = 'error';--> statement-breakpoint
UPDATE "share_link" SET "content" = jsonb_set("content", '{detail,trace,environment}', coalesce("content" #> '{detail,deploy,environment}', '"default"')) WHERE "content" ->> 'kind' = 'trace';--> statement-breakpoint
UPDATE "alert_notice" SET "notice" = jsonb_set("notice", '{rule,environment}', 'null');
