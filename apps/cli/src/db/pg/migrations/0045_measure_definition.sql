CREATE TABLE "measure_revision" (
	"release_id" text NOT NULL,
	"revision" integer NOT NULL,
	"definition" text NOT NULL,
	"recorded_by" integer NOT NULL,
	"recorded_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "measure_signature" (
	"release_id" text NOT NULL,
	"revision" integer NOT NULL,
	"assignment_id" integer NOT NULL,
	"staff_id" integer,
	"person_id" integer NOT NULL,
	"signed_at" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "measure_revision" ADD CONSTRAINT "measure_revision_release_id_initiative_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."initiative_release"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measure_revision" ADD CONSTRAINT "measure_revision_recorded_by_signin_person_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."signin_person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measure_signature" ADD CONSTRAINT "measure_signature_release_id_initiative_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."initiative_release"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measure_signature" ADD CONSTRAINT "measure_signature_assignment_id_project_role_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."project_role"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measure_signature" ADD CONSTRAINT "measure_signature_staff_id_staff_role_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_role"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measure_signature" ADD CONSTRAINT "measure_signature_person_id_signin_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."signin_person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "measure_version" ON "measure_revision" USING btree ("release_id","revision");--> statement-breakpoint
CREATE INDEX "measure_signatures" ON "measure_signature" USING btree ("release_id","revision");