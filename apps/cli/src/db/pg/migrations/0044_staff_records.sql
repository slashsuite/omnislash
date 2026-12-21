CREATE TABLE "staff_record" (
	"release_id" text NOT NULL,
	"rule" text NOT NULL,
	"revision" integer NOT NULL,
	"evidence" text NOT NULL,
	CONSTRAINT "staff_record_release_id_rule_pk" PRIMARY KEY("release_id","rule")
);
--> statement-breakpoint
ALTER TABLE "staff_record" ADD CONSTRAINT "staff_record_release_id_initiative_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."initiative_release"("id") ON DELETE no action ON UPDATE no action;