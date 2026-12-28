-- Two clicks at once could connect an assistant twice. The older connection stays.
DELETE FROM "oauth_consent" "newer" USING "oauth_consent" "older"
WHERE "newer"."user_id" = "older"."user_id" AND "newer"."client_id" = "older"."client_id" AND "newer"."id" > "older"."id";--> statement-breakpoint
DROP INDEX "oauth_consent_user_id_index";--> statement-breakpoint
ALTER TABLE "oauth_consent" ADD CONSTRAINT "oauth_consent_user_id_client_id_unique" UNIQUE("user_id","client_id");