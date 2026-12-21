CREATE TABLE "evidence_confirmation" (
	"release_id" text NOT NULL,
	"evidence" text NOT NULL,
	"seq" integer NOT NULL,
	"against" text NOT NULL,
	"confirmed_by" text NOT NULL,
	"confirmed_at" text NOT NULL,
	CONSTRAINT "evidence_confirmation_release_id_evidence_seq_pk" PRIMARY KEY("release_id","evidence","seq")
);
--> statement-breakpoint
CREATE TABLE "scoping_record" (
	"release_id" text NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"revision" integer NOT NULL,
	"record" text NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_at" text NOT NULL,
	CONSTRAINT "scoping_record_release_id_kind_key_revision_pk" PRIMARY KEY("release_id","kind","key","revision")
);
--> statement-breakpoint
ALTER TABLE "evidence_confirmation" ADD CONSTRAINT "evidence_confirmation_release_id_initiative_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."initiative_release"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scoping_record" ADD CONSTRAINT "scoping_record_release_id_initiative_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."initiative_release"("id") ON DELETE no action ON UPDATE no action;