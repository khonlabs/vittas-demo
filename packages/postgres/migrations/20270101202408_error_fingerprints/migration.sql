CREATE TABLE "error_fingerprint" (
	"project_id" uuid,
	"fingerprint" text,
	"issue_id" uuid NOT NULL,
	"method" integer NOT NULL,
	"place" text,
	"wording" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "error_fingerprint_pkey" PRIMARY KEY("project_id","fingerprint")
);
--> statement-breakpoint
CREATE INDEX "error_fingerprint_issue_id_index" ON "error_fingerprint" ("issue_id");--> statement-breakpoint
CREATE INDEX "error_fingerprint_project_id_place_index" ON "error_fingerprint" ("project_id","place");--> statement-breakpoint
ALTER TABLE "error_fingerprint" ADD CONSTRAINT "error_fingerprint_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "error_fingerprint" ADD CONSTRAINT "error_fingerprint_issue_id_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issue"("id") ON DELETE CASCADE;--> statement-breakpoint
-- No method has the number 0, so the worker reads these again and finds their fingerprints of today
INSERT INTO "error_fingerprint" ("project_id", "fingerprint", "issue_id", "method") SELECT "project_id", "fingerprint", "id", 0 FROM "issue" WHERE "kind" = 'error';
--> statement-breakpoint
-- Links that people shared before show the same as new ones
UPDATE "share_link" SET "content" = jsonb_set("content", '{detail,learned}', 'false') WHERE "content" ->> 'kind' = 'error';
