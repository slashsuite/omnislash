CREATE TABLE `architect_activity` (
	`team` text PRIMARY KEY NOT NULL,
	`hold_start` text,
	`hold_end` text,
	`restart_locked` integer DEFAULT 0 NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`idle_revision` integer,
	FOREIGN KEY (`team`) REFERENCES `project_group`(`name`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `architect_event` (
	`team` text NOT NULL,
	`source` text NOT NULL,
	`transition` text NOT NULL,
	PRIMARY KEY(`team`, `source`, `transition`),
	FOREIGN KEY (`team`) REFERENCES `architect_activity`(`team`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `architect_exception` (
	`team` text NOT NULL,
	`project_id` text NOT NULL,
	`item_id` text,
	FOREIGN KEY (`team`) REFERENCES `architect_activity`(`team`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `item`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `architect_project_exception` ON `architect_exception` (`team`,`project_id`) WHERE "architect_exception"."item_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `architect_item_exception` ON `architect_exception` (`team`,`project_id`,`item_id`);