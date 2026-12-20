DROP INDEX `initiative_seq_unique`;--> statement-breakpoint
ALTER TABLE `initiative` ADD `workspace` text DEFAULT 'live' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `initiative_workspace_seq` ON `initiative` (`workspace`,`seq`);