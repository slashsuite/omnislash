CREATE TABLE `pack_review` (
	`revision_id` text PRIMARY KEY NOT NULL,
	`checked_by` text NOT NULL,
	`at` text NOT NULL,
	FOREIGN KEY (`revision_id`) REFERENCES `pack_revision`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `pack_revision` (
	`id` text PRIMARY KEY NOT NULL,
	`release_id` text NOT NULL,
	`key` text NOT NULL,
	`revision` integer NOT NULL,
	`record` text NOT NULL,
	`author` text NOT NULL,
	`at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pack_release_revision` ON `pack_revision` (`release_id`,`key`,`revision`);