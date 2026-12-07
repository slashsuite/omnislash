ALTER TABLE `archive_scheduled_job` ADD `only_while_building` integer;--> statement-breakpoint
ALTER TABLE `scheduled_job` ADD `only_while_building` integer DEFAULT 0 NOT NULL;