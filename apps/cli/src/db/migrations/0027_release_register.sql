CREATE TABLE `initiative` (
	`key` text PRIMARY KEY NOT NULL,
	`seq` integer NOT NULL,
	`title` text NOT NULL,
	`business` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `initiative_seq_unique` ON `initiative` (`seq`);--> statement-breakpoint
CREATE TABLE `initiative_release` (
	`id` text PRIMARY KEY NOT NULL,
	`initiative_key` text NOT NULL,
	`seq` integer NOT NULL,
	`stage` integer NOT NULL,
	`state` text NOT NULL,
	`close_reason` text,
	`opened_at` text NOT NULL,
	`stage_entered_at` text NOT NULL,
	`closed_at` text,
	FOREIGN KEY (`initiative_key`) REFERENCES `initiative`(`key`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `initiative_release_seq` ON `initiative_release` (`initiative_key`,`seq`);