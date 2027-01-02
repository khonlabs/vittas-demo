ALTER TABLE "issue" ADD COLUMN "worsened_at" timestamp with time zone;--> statement-breakpoint
-- Links that people shared before show the same as new ones, and nobody kept the deploy before those
UPDATE "share_link" SET "content" = jsonb_set(jsonb_set("content", '{detail,group,worsenedAt}', 'null'), '{detail,deployBefore}', 'null') WHERE "content" ->> 'kind' = 'error';
--> statement-breakpoint
UPDATE "share_link" SET "content" = jsonb_set(jsonb_set("content", '{issue,worsenedAt}', 'null'), '{issue,deployBefore}', 'null') WHERE "content" ->> 'kind' = 'issue';
