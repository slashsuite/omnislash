CREATE TABLE `archive_role_step` (
	`id` integer,
	`team` text,
	`role` text,
	`body` text,
	`ticket_ref` text,
	`written_by_run` integer,
	`created_at` text,
	`sent_runs` text,
	`closed_at` text,
	`close_reason` text,
	`close_note` text,
	`archived_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `role_step` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`team` text NOT NULL,
	`role` text NOT NULL,
	`body` text NOT NULL,
	`ticket_ref` text,
	`written_by_run` integer,
	`created_at` text NOT NULL,
	`sent_runs` text DEFAULT '[]' NOT NULL,
	`closed_at` text,
	`close_reason` text,
	`close_note` text,
	FOREIGN KEY (`team`) REFERENCES `project_group`(`name`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_role_step_open` ON `role_step` (`team`,`role`,`closed_at`,`id`);