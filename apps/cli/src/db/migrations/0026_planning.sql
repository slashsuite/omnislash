CREATE TABLE `archive_planning_detail` (
	`item_id` text,
	`kind` text,
	`initiative` text,
	`release` text,
	`key` text,
	`blocking` integer,
	`owner` text,
	`due` text,
	`scope_state` text,
	`priority` text,
	`scope_key` text,
	`step` integer,
	`covers` text,
	`test_key` text,
	`resolution` text,
	`archived_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `planning_detail` (
	`item_id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`initiative` text NOT NULL,
	`release` text NOT NULL,
	`key` text NOT NULL,
	`blocking` integer,
	`owner` text,
	`due` text,
	`scope_state` text,
	`priority` text,
	`scope_key` text,
	`step` integer,
	`covers` text,
	`test_key` text,
	`resolution` text,
	FOREIGN KEY (`item_id`) REFERENCES `item`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_planning_key` ON `planning_detail` (`initiative`,`key`);