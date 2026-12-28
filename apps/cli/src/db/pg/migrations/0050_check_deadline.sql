CREATE TABLE "check_deadline" (
	"release_id" text NOT NULL,
	"area" text NOT NULL,
	"check_id" text NOT NULL,
	"revision" integer NOT NULL,
	"due_on" text,
	"person_id" integer NOT NULL,
	"recorded_at" text NOT NULL,
	CONSTRAINT "check_deadline_pk" PRIMARY KEY("release_id","area","check_id","revision")
);
--> statement-breakpoint
ALTER TABLE "check_deadline" ADD CONSTRAINT "check_deadline_release_id_initiative_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."initiative_release"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_deadline" ADD CONSTRAINT "check_deadline_person_id_signin_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."signin_person"("id") ON DELETE no action ON UPDATE no action;