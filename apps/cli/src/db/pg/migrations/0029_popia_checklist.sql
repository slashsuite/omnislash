CREATE TABLE "popia_history" (
	"initiative" text NOT NULL,
	"release" text NOT NULL,
	"pop_id" text NOT NULL,
	"action" text NOT NULL,
	"actor" text NOT NULL,
	"actor_role" text NOT NULL,
	"at" text NOT NULL,
	"payload" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "popia_item" (
	"initiative" text NOT NULL,
	"release" text NOT NULL,
	"pop_id" text NOT NULL,
	"discovery" integer DEFAULT 0 NOT NULL,
	"applicable" integer,
	"evidence" text DEFAULT '[]' NOT NULL,
	"reason" text,
	"recorded_by" text,
	"recorded_at" text,
	"decision" text,
	"exception" integer DEFAULT 0 NOT NULL,
	"exception_evidence" text DEFAULT '[]' NOT NULL,
	"decided_by" text,
	"decided_role" text,
	"decided_at" text,
	"reopened_reason" text,
	"revision" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "popia_release_item" ON "popia_item" USING btree ("initiative","release","pop_id");