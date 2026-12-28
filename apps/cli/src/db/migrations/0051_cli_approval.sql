CREATE TABLE `cli_approval` (
	`device_hash` text PRIMARY KEY NOT NULL,
	`code_hash` text NOT NULL,
	`expires_at` text NOT NULL,
	`person_id` integer,
	FOREIGN KEY (`person_id`) REFERENCES `signin_person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cli_approval_code_hash_unique` ON `cli_approval` (`code_hash`);--> statement-breakpoint
ALTER TABLE `signin_session` ADD `kind` text DEFAULT 'web' NOT NULL;