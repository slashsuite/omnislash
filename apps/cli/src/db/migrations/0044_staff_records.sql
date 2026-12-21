CREATE TABLE `staff_record` (
	`release_id` text NOT NULL,
	`rule` text NOT NULL,
	`revision` integer NOT NULL,
	`evidence` text NOT NULL,
	PRIMARY KEY(`release_id`, `rule`),
	FOREIGN KEY (`release_id`) REFERENCES `initiative_release`(`id`) ON UPDATE no action ON DELETE no action
);
