CREATE TABLE "job_run" (
	"job" text PRIMARY KEY,
	"succeeded_at" timestamp with time zone,
	"late_at" timestamp with time zone NOT NULL,
	"error" text
);
