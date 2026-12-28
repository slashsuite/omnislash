CREATE TABLE `evidence_confirmation` (
	`release_id` text NOT NULL,
	`evidence` text NOT NULL,
	`seq` integer NOT NULL,
	`against` text NOT NULL,
	`confirmed_by` text NOT NULL,
	`confirmed_at` text NOT NULL,
	PRIMARY KEY(`release_id`, `evidence`, `seq`),
	FOREIGN KEY (`release_id`) REFERENCES `initiative_release`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `scoping_record` (
	`release_id` text NOT NULL,
	`kind` text NOT NULL,
	`key` text NOT NULL,
	`revision` integer NOT NULL,
	`record` text NOT NULL,
	`recorded_by` text NOT NULL,
	`recorded_at` text NOT NULL,
	PRIMARY KEY(`release_id`, `kind`, `key`, `revision`),
	FOREIGN KEY (`release_id`) REFERENCES `initiative_release`(`id`) ON UPDATE no action ON DELETE no action
);
