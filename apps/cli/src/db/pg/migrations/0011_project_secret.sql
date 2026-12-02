CREATE TABLE "project_secret" (
	"project_id" text NOT NULL,
	"name" text NOT NULL,
	"version" integer NOT NULL,
	"ciphertext" text NOT NULL,
	"iv" text NOT NULL,
	"auth_tag" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" text NOT NULL,
	"retired_at" text,
	CONSTRAINT "project_secret_project_id_name_version_pk" PRIMARY KEY("project_id","name","version")
);
--> statement-breakpoint
ALTER TABLE "project_secret" ADD CONSTRAINT "project_secret_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE no action ON UPDATE no action;