CREATE TABLE "cli_approval" (
	"device_hash" text PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" text NOT NULL,
	"person_id" integer,
	CONSTRAINT "cli_approval_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
ALTER TABLE "signin_session" ADD COLUMN "kind" text DEFAULT 'web' NOT NULL;--> statement-breakpoint
ALTER TABLE "cli_approval" ADD CONSTRAINT "cli_approval_person_id_signin_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."signin_person"("id") ON DELETE cascade ON UPDATE no action;