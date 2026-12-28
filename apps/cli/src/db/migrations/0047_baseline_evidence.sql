CREATE TABLE `baseline_revision` (
	`release_id` text NOT NULL,
	`revision` integer NOT NULL,
	`evidence` text NOT NULL,
	`recorded_by` text NOT NULL,
	`recorded_at` text NOT NULL,
	PRIMARY KEY(`release_id`, `revision`),
	FOREIGN KEY (`release_id`) REFERENCES `initiative_release`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `baseline_signature` (
	`release_id` text NOT NULL,
	`revision` integer NOT NULL,
	`role` text NOT NULL,
	`process_revision` integer NOT NULL,
	`map_revision` integer NOT NULL,
	`staff_revision` integer NOT NULL,
	`signed_by` text NOT NULL,
	`signed_at` text NOT NULL,
	PRIMARY KEY(`release_id`, `revision`, `role`),
	FOREIGN KEY (`release_id`) REFERENCES `initiative_release`(`id`) ON UPDATE no action ON DELETE no action
);
