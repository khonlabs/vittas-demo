-- Until now an import counted for every project that is here, so the ones of a finished import are all of them
ALTER TABLE "telemetry_import" ADD COLUMN "projects" uuid[];--> statement-breakpoint
ALTER TABLE "telemetry_import" ADD COLUMN "is_finished" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "telemetry_import" SET
  "projects" = coalesce("projects_to_come", ARRAY(SELECT "id" FROM "project")),
  "is_finished" = "projects_to_come" IS NULL;--> statement-breakpoint
ALTER TABLE "telemetry_import" ALTER COLUMN "projects" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "telemetry_import" DROP COLUMN "until";--> statement-breakpoint
ALTER TABLE "telemetry_import" DROP COLUMN "projects_to_come";
