ALTER TYPE "organization_role" ADD VALUE 'admin' BEFORE 'member';--> statement-breakpoint
ALTER TABLE "user" RENAME COLUMN "is_admin" TO "is_operator";