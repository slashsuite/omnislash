CREATE TABLE `steering_decision` (
	`id` text PRIMARY KEY NOT NULL,
	`release_id` text NOT NULL,
	`n` integer NOT NULL,
	`move` text NOT NULL,
	`from_state` text NOT NULL,
	`to_state` text NOT NULL,
	`decided_on` text NOT NULL,
	`next_review_on` text,
	`deadline` text,
	`decided_by` text NOT NULL,
	`person_id` integer NOT NULL,
	`decided_at` text NOT NULL,
	FOREIGN KEY (`release_id`) REFERENCES `initiative_release`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`person_id`) REFERENCES `signin_person`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `steering_decision_release_n` ON `steering_decision` (`release_id`,`n`);