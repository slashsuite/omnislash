CREATE TABLE `measure_revision` (
	`release_id` text NOT NULL,
	`revision` integer NOT NULL,
	`definition` text NOT NULL,
	`recorded_by` integer NOT NULL,
	`recorded_at` text NOT NULL,
	FOREIGN KEY (`release_id`) REFERENCES `initiative_release`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recorded_by`) REFERENCES `signin_person`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `measure_version` ON `measure_revision` (`release_id`,`revision`);--> statement-breakpoint
CREATE TABLE `measure_signature` (
	`release_id` text NOT NULL,
	`revision` integer NOT NULL,
	`assignment_id` integer NOT NULL,
	`staff_id` integer,
	`person_id` integer NOT NULL,
	`signed_at` text NOT NULL,
	FOREIGN KEY (`release_id`) REFERENCES `initiative_release`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assignment_id`) REFERENCES `project_role`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`staff_id`) REFERENCES `staff_role`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`person_id`) REFERENCES `signin_person`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `measure_signatures` ON `measure_signature` (`release_id`,`revision`);