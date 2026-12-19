CREATE TABLE "initiative" (
	"key" text PRIMARY KEY NOT NULL,
	"seq" integer NOT NULL,
	"title" text NOT NULL,
	"business" text NOT NULL,
	"created_at" text NOT NULL,
	CONSTRAINT "initiative_seq_unique" UNIQUE("seq")
);
--> statement-breakpoint
CREATE TABLE "initiative_release" (
	"id" text PRIMARY KEY NOT NULL,
	"initiative_key" text NOT NULL,
	"seq" integer NOT NULL,
	"stage" integer NOT NULL,
	"state" text NOT NULL,
	"close_reason" text,
	"opened_at" text NOT NULL,
	"stage_entered_at" text NOT NULL,
	"closed_at" text
);
--> statement-breakpoint
ALTER TABLE "initiative_release" ADD CONSTRAINT "initiative_release_initiative_key_initiative_key_fk" FOREIGN KEY ("initiative_key") REFERENCES "public"."initiative"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "initiative_release_seq" ON "initiative_release" USING btree ("initiative_key","seq");