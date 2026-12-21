CREATE TABLE "baseline_revision" (
	"release_id" text NOT NULL,
	"revision" integer NOT NULL,
	"evidence" text NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_at" text NOT NULL,
	CONSTRAINT "baseline_revision_release_id_revision_pk" PRIMARY KEY("release_id","revision")
);
--> statement-breakpoint
CREATE TABLE "baseline_signature" (
	"release_id" text NOT NULL,
	"revision" integer NOT NULL,
	"role" text NOT NULL,
	"process_revision" integer NOT NULL,
	"map_revision" integer NOT NULL,
	"staff_revision" integer NOT NULL,
	"signed_by" text NOT NULL,
	"signed_at" text NOT NULL,
	CONSTRAINT "baseline_signature_release_id_revision_role_pk" PRIMARY KEY("release_id","revision","role")
);
--> statement-breakpoint
ALTER TABLE "baseline_revision" ADD CONSTRAINT "baseline_revision_release_id_initiative_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."initiative_release"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baseline_signature" ADD CONSTRAINT "baseline_signature_release_id_initiative_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."initiative_release"("id") ON DELETE no action ON UPDATE no action;