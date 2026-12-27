CREATE TABLE "retention" (
	"id" boolean PRIMARY KEY DEFAULT true,
	"detail_days" integer NOT NULL,
	"number_days" integer NOT NULL,
	"max_bytes" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "retention_has_one_row" CHECK ("id")
);
