CREATE TABLE `project_solo` (
	`id` text PRIMARY KEY NOT NULL,
	`initiative_key` text NOT NULL,
	`person` text NOT NULL,
	`enabled_by` text NOT NULL,
	`enabled_at` text NOT NULL,
	`reason` text NOT NULL,
	`ended_at` text,
	`ended_by` text,
	`end_reason` text,
	FOREIGN KEY (`initiative_key`) REFERENCES `initiative`(`key`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_solo_active` ON `project_solo` (`initiative_key`) WHERE "project_solo"."ended_at" is null;--> statement-breakpoint
ALTER TABLE `pack_review` ADD `solo` integer DEFAULT 0 NOT NULL;