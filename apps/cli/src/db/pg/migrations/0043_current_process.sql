CREATE TABLE "process_revision" (
	"release_id" text NOT NULL,
	"revision" integer NOT NULL,
	"shared_revision" integer NOT NULL,
	"evidence" text NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_at" text NOT NULL,
	CONSTRAINT "process_revision_release_id_revision_pk" PRIMARY KEY("release_id","revision")
);
--> statement-breakpoint
CREATE TABLE "process_validation" (
	"release_id" text NOT NULL,
	"revision" integer NOT NULL,
	"owner" text NOT NULL,
	"signed_by" text NOT NULL,
	"signed_at" text NOT NULL,
	CONSTRAINT "process_validation_release_id_revision_owner_pk" PRIMARY KEY("release_id","revision","owner")
);
--> statement-breakpoint
ALTER TABLE "process_revision" ADD CONSTRAINT "process_revision_release_id_initiative_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."initiative_release"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_validation" ADD CONSTRAINT "process_validation_release_id_initiative_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."initiative_release"("id") ON DELETE no action ON UPDATE no action;