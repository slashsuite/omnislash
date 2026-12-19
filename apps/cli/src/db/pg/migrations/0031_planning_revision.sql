ALTER TABLE "archive_planning_detail" ADD COLUMN "revision" integer;--> statement-breakpoint
ALTER TABLE "planning_detail" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;