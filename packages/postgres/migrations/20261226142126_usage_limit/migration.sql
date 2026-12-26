CREATE TABLE "usage_limit" (
	"organization_id" uuid PRIMARY KEY,
	"limit_bytes" bigint NOT NULL,
	"percents" integer[] NOT NULL,
	"channel" "alert_channel",
	"target" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_notice" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"organization_id" uuid NOT NULL,
	"month" text NOT NULL,
	"limit_bytes" bigint NOT NULL,
	"percent" integer NOT NULL,
	"notice" jsonb NOT NULL,
	"status" "delivery_status" DEFAULT 'pending'::"delivery_status" NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_notice_organization_id_month_limit_bytes_percent_unique" UNIQUE("organization_id","month","limit_bytes","percent")
);
--> statement-breakpoint
CREATE INDEX "usage_notice_status_next_attempt_at_index" ON "usage_notice" ("status","next_attempt_at");--> statement-breakpoint
ALTER TABLE "usage_limit" ADD CONSTRAINT "usage_limit_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "usage_notice" ADD CONSTRAINT "usage_notice_organization_id_usage_limit_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "usage_limit"("organization_id") ON DELETE CASCADE;