CREATE TABLE "project_solo" (
	"id" text PRIMARY KEY NOT NULL,
	"initiative_key" text NOT NULL,
	"person" text NOT NULL,
	"enabled_by" text NOT NULL,
	"enabled_at" text NOT NULL,
	"reason" text NOT NULL,
	"ended_at" text,
	"ended_by" text,
	"end_reason" text
);
--> statement-breakpoint
ALTER TABLE "pack_review" ADD COLUMN "solo" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "project_solo" ADD CONSTRAINT "project_solo_initiative_key_initiative_key_fk" FOREIGN KEY ("initiative_key") REFERENCES "public"."initiative"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_solo_active" ON "project_solo" USING btree ("initiative_key") WHERE "project_solo"."ended_at" is null;