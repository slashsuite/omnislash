CREATE TABLE "pack_review" (
	"revision_id" text PRIMARY KEY NOT NULL,
	"checked_by" text NOT NULL,
	"at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pack_revision" (
	"id" text PRIMARY KEY NOT NULL,
	"release_id" text NOT NULL,
	"key" text NOT NULL,
	"revision" integer NOT NULL,
	"record" text NOT NULL,
	"author" text NOT NULL,
	"at" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pack_review" ADD CONSTRAINT "pack_review_revision_id_pack_revision_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."pack_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pack_release_revision" ON "pack_revision" USING btree ("release_id","key","revision");