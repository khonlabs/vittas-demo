ALTER TABLE "issue" ADD COLUMN "recovered" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- These were one issue for each route that waits for the service. The worker opens one for all of them when it is still slow.
DELETE FROM "issue" WHERE "kind" = 'slow_dependency';--> statement-breakpoint
-- Links that people shared before show the same as new ones
UPDATE "share_link" SET "content" = jsonb_set("content", '{issue,recoveredAt}', 'null') WHERE "content" ->> 'kind' = 'issue';--> statement-breakpoint
UPDATE "share_link" SET "content" = jsonb_set("content", '{issue,evidence}', (
	SELECT jsonb_agg(CASE "item" ->> 'type'
		WHEN 'dependency' THEN "item" || jsonb_build_object('routes', jsonb_build_array(split_part("content" #>> '{issue,title}', ' waits ', 1)))
		ELSE "item" END ORDER BY "place")
	FROM jsonb_array_elements("content" #> '{issue,evidence}') WITH ORDINALITY AS "copied" ("item", "place")
)) WHERE "content" #>> '{issue,kind}' = 'slow_dependency';
