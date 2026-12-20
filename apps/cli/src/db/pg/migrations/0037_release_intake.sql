CREATE TABLE "release_intake" (
	"release_id" text PRIMARY KEY NOT NULL,
	"problem" text NOT NULL,
	"who_today" text NOT NULL,
	"volume" text NOT NULL,
	"time_per_item" text,
	"success" text NOT NULL,
	"safe_example" text NOT NULL,
	"requested_by" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "release_intake" ADD CONSTRAINT "release_intake_release_id_initiative_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."initiative_release"("id") ON DELETE no action ON UPDATE no action;