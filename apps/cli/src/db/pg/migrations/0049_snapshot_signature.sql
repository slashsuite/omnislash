CREATE TABLE "snapshot_signature" (
	"snapshot_id" text NOT NULL,
	"decision" text NOT NULL,
	"person_id" integer NOT NULL,
	"signed_at" text NOT NULL,
	"key_id" text NOT NULL,
	"record_version" text NOT NULL,
	"hmac" text NOT NULL,
	CONSTRAINT "snapshot_signature_snapshot_id_decision_pk" PRIMARY KEY("snapshot_id","decision")
);
--> statement-breakpoint
ALTER TABLE "snapshot_signature" ADD CONSTRAINT "snapshot_signature_snapshot_id_package_snapshot_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."package_snapshot"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snapshot_signature" ADD CONSTRAINT "snapshot_signature_person_id_signin_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."signin_person"("id") ON DELETE no action ON UPDATE no action;