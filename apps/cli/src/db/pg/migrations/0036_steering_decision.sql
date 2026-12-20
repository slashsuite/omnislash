CREATE TABLE "steering_decision" (
	"id" text PRIMARY KEY NOT NULL,
	"release_id" text NOT NULL,
	"n" integer NOT NULL,
	"move" text NOT NULL,
	"from_state" text NOT NULL,
	"to_state" text NOT NULL,
	"decided_on" text NOT NULL,
	"next_review_on" text,
	"deadline" text,
	"decided_by" text NOT NULL,
	"person_id" integer NOT NULL,
	"decided_at" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "steering_decision" ADD CONSTRAINT "steering_decision_release_id_initiative_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."initiative_release"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "steering_decision" ADD CONSTRAINT "steering_decision_person_id_signin_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."signin_person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "steering_decision_release_n" ON "steering_decision" USING btree ("release_id","n");