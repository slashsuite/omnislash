CREATE TABLE `signin_person` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`google_sub` text NOT NULL,
	`email` text NOT NULL,
	`name` text NOT NULL,
	`hd` text NOT NULL,
	`created_at` text NOT NULL,
	`last_signin_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `signin_person_google_sub_unique` ON `signin_person` (`google_sub`);--> statement-breakpoint
CREATE INDEX `signin_person_email` ON `signin_person` (`email`);--> statement-breakpoint
CREATE TABLE `signin_session` (
	`token_sha256` text PRIMARY KEY NOT NULL,
	`person_id` integer NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `signin_person`(`id`) ON UPDATE no action ON DELETE cascade
);
