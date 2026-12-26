CREATE TABLE "assistant_organization" (
	"consent_id" uuid,
	"organization_id" uuid,
	"user_id" uuid NOT NULL,
	CONSTRAINT "assistant_organization_pkey" PRIMARY KEY("consent_id","organization_id")
);
--> statement-breakpoint
CREATE INDEX "assistant_organization_organization_id_user_id_index" ON "assistant_organization" ("organization_id","user_id");--> statement-breakpoint
ALTER TABLE "assistant_organization" ADD CONSTRAINT "assistant_organization_consent_id_oauth_consent_id_fkey" FOREIGN KEY ("consent_id") REFERENCES "oauth_consent"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "assistant_organization" ADD CONSTRAINT "assistant_organization_jM3Z3AqdaJAr_fkey" FOREIGN KEY ("organization_id","user_id") REFERENCES "organization_member"("organization_id","user_id") ON DELETE CASCADE;--> statement-breakpoint
-- Assistants that are connected already keep reading every organization of their user
INSERT INTO "assistant_organization" ("consent_id", "organization_id", "user_id")
SELECT "oauth_consent"."id", "organization_member"."organization_id", "organization_member"."user_id"
FROM "oauth_consent" JOIN "organization_member" ON "organization_member"."user_id" = "oauth_consent"."user_id";
