CREATE TABLE `package_snapshot` (
	`id` text PRIMARY KEY NOT NULL,
	`release_id` text NOT NULL,
	`n` integer NOT NULL,
	`doc_item_id` text NOT NULL,
	`doc_version` integer NOT NULL,
	`frozen_by` text NOT NULL,
	`person_id` integer NOT NULL,
	`frozen_at` text NOT NULL,
	FOREIGN KEY (`release_id`) REFERENCES `initiative_release`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`person_id`) REFERENCES `signin_person`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `package_snapshot_release_n` ON `package_snapshot` (`release_id`,`n`);--> statement-breakpoint
CREATE TABLE `snapshot_item` (
	`snapshot_id` text NOT NULL,
	`source` text NOT NULL,
	`key` text NOT NULL,
	`item_id` text,
	`revision` integer NOT NULL,
	`content` text NOT NULL,
	PRIMARY KEY(`snapshot_id`, `source`, `key`),
	FOREIGN KEY (`snapshot_id`) REFERENCES `package_snapshot`(`id`) ON UPDATE no action ON DELETE no action
);
