-- Saved explanations name no cause and were not checked for what they say about the deploy. Asking again makes a new one.
DELETE FROM "issue_explanation";--> statement-breakpoint
-- How often an error happened was saved with its issue in the first two hours and never changed after that
UPDATE "issue" SET "evidence" = (
  SELECT jsonb_agg(CASE WHEN item->>'type' = 'exception' THEN item || '{"count": null}'::jsonb ELSE item END ORDER BY position)
  FROM jsonb_array_elements("evidence") WITH ORDINALITY AS items(item, position)
) WHERE "kind" = 'error' AND "evidence" @> '[{"type": "exception"}]';
