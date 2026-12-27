CREATE TABLE "telemetry_import" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"until" timestamp with time zone NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL
);
