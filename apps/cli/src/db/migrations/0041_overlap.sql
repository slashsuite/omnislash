CREATE TABLE `overlap_check` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`release_id` text NOT NULL,
	`stage` text NOT NULL,
	`reason` text,
	`checked_on` text NOT NULL,
	`due_on` text NOT NULL,
	`recorded_by` text NOT NULL,
	FOREIGN KEY (`release_id`) REFERENCES `initiative_release`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_overlap_release` ON `overlap_check` (`release_id`,`checked_on`);--> statement-breakpoint
CREATE TABLE `overlap_match` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`check_id` integer NOT NULL,
	`kind` text NOT NULL,
	`target` text NOT NULL,
	`note` text NOT NULL,
	`recorded_by` text NOT NULL,
	`recorded_on` text NOT NULL,
	`decision` text,
	`decided_by` text,
	`decided_on` text,
	FOREIGN KEY (`check_id`) REFERENCES `overlap_check`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_overlap_target` ON `overlap_match` (`check_id`,`kind`,`target`);