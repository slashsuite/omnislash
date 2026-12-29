CREATE TABLE "architect_activity" (
	"team" text PRIMARY KEY NOT NULL,
	"hold_start" text,
	"hold_end" text,
	"restart_locked" integer DEFAULT 0 NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"idle_revision" integer
);
--> statement-breakpoint
CREATE TABLE "architect_event" (
	"team" text NOT NULL,
	"source" text NOT NULL,
	"transition" text NOT NULL,
	CONSTRAINT "architect_event_team_source_transition_pk" PRIMARY KEY("team","source","transition")
);
--> statement-breakpoint
CREATE TABLE "architect_exception" (
	"team" text NOT NULL,
	"project_id" text NOT NULL,
	"item_id" text
);
--> statement-breakpoint
ALTER TABLE "architect_activity" ADD CONSTRAINT "architect_activity_team_project_group_name_fk" FOREIGN KEY ("team") REFERENCES "public"."project_group"("name") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "architect_event" ADD CONSTRAINT "architect_event_team_architect_activity_team_fk" FOREIGN KEY ("team") REFERENCES "public"."architect_activity"("team") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "architect_exception" ADD CONSTRAINT "architect_exception_team_architect_activity_team_fk" FOREIGN KEY ("team") REFERENCES "public"."architect_activity"("team") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "architect_exception" ADD CONSTRAINT "architect_exception_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "architect_exception" ADD CONSTRAINT "architect_exception_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "architect_project_exception" ON "architect_exception" USING btree ("team","project_id") WHERE "architect_exception"."item_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "architect_item_exception" ON "architect_exception" USING btree ("team","project_id","item_id");