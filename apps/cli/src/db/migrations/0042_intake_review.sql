CREATE TABLE `intake_budget` (
	`release_id` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`recorded_by` text NOT NULL,
	`recorded_at` text NOT NULL,
	FOREIGN KEY (`release_id`) REFERENCES `release_intake`(`release_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `intake_decision` (
	`release_id` text NOT NULL,
	`revision` integer NOT NULL,
	`outcome` text NOT NULL,
	`reason` text,
	`signed_by` text NOT NULL,
	`signed_at` text NOT NULL,
	PRIMARY KEY(`release_id`, `revision`),
	FOREIGN KEY (`release_id`) REFERENCES `release_intake`(`release_id`) ON UPDATE no action ON DELETE no action
);
