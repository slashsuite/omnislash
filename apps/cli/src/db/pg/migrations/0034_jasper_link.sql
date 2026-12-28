CREATE TABLE "jasper_link" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"target" text NOT NULL,
	"mail_id" integer,
	"created_at" text NOT NULL,
	CONSTRAINT "jasper_link_mail_id_unique" UNIQUE("mail_id")
);
