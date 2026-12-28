CREATE TABLE "held_input" (
	"id" text PRIMARY KEY NOT NULL,
	"target" text NOT NULL,
	"body" text,
	"kind" text NOT NULL,
	"state" text NOT NULL,
	"held_by" text NOT NULL,
	"held_at" text NOT NULL,
	"expires_at" text NOT NULL,
	"decided_by" text,
	"decided_at" text
);
--> statement-breakpoint
CREATE INDEX "idx_held_input_expiry" ON "held_input" USING btree ("state","expires_at");