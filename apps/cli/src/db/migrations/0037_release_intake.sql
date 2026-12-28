CREATE TABLE `release_intake` (
	`release_id` text PRIMARY KEY NOT NULL,
	`problem` text NOT NULL,
	`who_today` text NOT NULL,
	`volume` text NOT NULL,
	`time_per_item` text,
	`success` text NOT NULL,
	`safe_example` text NOT NULL,
	`requested_by` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`updated_by` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`release_id`) REFERENCES `initiative_release`(`id`) ON UPDATE no action ON DELETE no action
);
