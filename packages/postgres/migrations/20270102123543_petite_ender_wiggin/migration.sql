CREATE TYPE "question_status" AS ENUM('pending', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "chat_question" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"project_id" uuid NOT NULL,
	"issue_id" uuid,
	"trace_id" text,
	"text" text NOT NULL,
	"status" "question_status" DEFAULT 'pending'::"question_status" NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"answer" jsonb,
	"error" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"asked_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "chat_question_subject" CHECK (num_nonnulls("issue_id", "trace_id") = 1)
);
--> statement-breakpoint
CREATE INDEX "chat_question_issue_id_created_at_index" ON "chat_question" ("issue_id","created_at");--> statement-breakpoint
CREATE INDEX "chat_question_project_id_trace_id_created_at_index" ON "chat_question" ("project_id","trace_id","created_at");--> statement-breakpoint
CREATE INDEX "chat_question_pending" ON "chat_question" ("created_at") WHERE "status" = 'pending';--> statement-breakpoint
ALTER TABLE "chat_question" ADD CONSTRAINT "chat_question_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_question" ADD CONSTRAINT "chat_question_issue_id_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issue"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_question" ADD CONSTRAINT "chat_question_asked_by_user_id_fkey" FOREIGN KEY ("asked_by") REFERENCES "user"("id") ON DELETE SET NULL;