CREATE TABLE "package_snapshot" (
	"id" text PRIMARY KEY NOT NULL,
	"release_id" text NOT NULL,
	"n" integer NOT NULL,
	"doc_item_id" text NOT NULL,
	"doc_version" integer NOT NULL,
	"frozen_by" text NOT NULL,
	"person_id" integer NOT NULL,
	"frozen_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "snapshot_item" (
	"snapshot_id" text NOT NULL,
	"source" text NOT NULL,
	"key" text NOT NULL,
	"item_id" text,
	"revision" integer NOT NULL,
	"content" text NOT NULL,
	CONSTRAINT "snapshot_item_snapshot_id_source_key_pk" PRIMARY KEY("snapshot_id","source","key")
);
--> statement-breakpoint
ALTER TABLE "package_snapshot" ADD CONSTRAINT "package_snapshot_release_id_initiative_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."initiative_release"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "package_snapshot" ADD CONSTRAINT "package_snapshot_person_id_signin_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."signin_person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snapshot_item" ADD CONSTRAINT "snapshot_item_snapshot_id_package_snapshot_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."package_snapshot"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "package_snapshot_release_n" ON "package_snapshot" USING btree ("release_id","n");