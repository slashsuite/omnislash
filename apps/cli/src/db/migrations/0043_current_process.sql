CREATE TABLE `process_revision` (
	`release_id` text NOT NULL,
	`revision` integer NOT NULL,
	`shared_revision` integer NOT NULL,
	`evidence` text NOT NULL,
	`recorded_by` text NOT NULL,
	`recorded_at` text NOT NULL,
	PRIMARY KEY(`release_id`, `revision`),
	FOREIGN KEY (`release_id`) REFERENCES `initiative_release`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `process_validation` (
	`release_id` text NOT NULL,
	`revision` integer NOT NULL,
	`owner` text NOT NULL,
	`signed_by` text NOT NULL,
	`signed_at` text NOT NULL,
	PRIMARY KEY(`release_id`, `revision`, `owner`),
	FOREIGN KEY (`release_id`) REFERENCES `initiative_release`(`id`) ON UPDATE no action ON DELETE no action
);
