ALTER TABLE "initiative" DROP CONSTRAINT "initiative_seq_unique";--> statement-breakpoint
ALTER TABLE "initiative" ADD COLUMN "workspace" text DEFAULT 'live' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "initiative_workspace_seq" ON "initiative" USING btree ("workspace","seq");