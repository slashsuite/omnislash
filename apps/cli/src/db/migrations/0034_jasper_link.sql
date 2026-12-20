CREATE TABLE `jasper_link` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`target` text NOT NULL,
	`mail_id` integer,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `jasper_link_mail_id_unique` ON `jasper_link` (`mail_id`);