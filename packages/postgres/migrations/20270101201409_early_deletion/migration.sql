CREATE TABLE "early_deletion" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"before" timestamp with time zone NOT NULL,
	"bytes" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
