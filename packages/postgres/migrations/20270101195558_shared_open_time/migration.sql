-- Nobody knows anymore how long the requests in these copies stayed open. Links that people shared before would not open without the field.
UPDATE "share_link" SET "content" = jsonb_set("content", '{detail,trace,openFor}', 'null') WHERE "content" ->> 'kind' = 'trace';--> statement-breakpoint
UPDATE "share_link" SET "content" = jsonb_set("content", '{detail,traces}', (
	SELECT coalesce(jsonb_agg("trace" || '{"openFor": null}' ORDER BY "place"), '[]')
	FROM jsonb_array_elements("content" #> '{detail,traces}') WITH ORDINALITY AS "copied" ("trace", "place")
)) WHERE "content" ->> 'kind' = 'error';
