CREATE TABLE "intake_budget" (
	"release_id" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "intake_decision" (
	"release_id" text NOT NULL,
	"revision" integer NOT NULL,
	"outcome" text NOT NULL,
	"reason" text,
	"signed_by" text NOT NULL,
	"signed_at" text NOT NULL,
	CONSTRAINT "intake_decision_release_id_revision_pk" PRIMARY KEY("release_id","revision")
);
--> statement-breakpoint
ALTER TABLE "intake_budget" ADD CONSTRAINT "intake_budget_release_id_release_intake_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."release_intake"("release_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_decision" ADD CONSTRAINT "intake_decision_release_id_release_intake_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."release_intake"("release_id") ON DELETE no action ON UPDATE no action;