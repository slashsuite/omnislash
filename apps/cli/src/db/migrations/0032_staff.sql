CREATE TABLE `project_role` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`initiative_key` text NOT NULL,
	`role` text NOT NULL,
	`email` text NOT NULL,
	`assigned_by` text NOT NULL,
	`assigned_at` text NOT NULL,
	`ended_at` text,
	`ended_by` text,
	FOREIGN KEY (`initiative_key`) REFERENCES `initiative`(`key`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_role_active` ON `project_role` (`initiative_key`,`role`) WHERE "project_role"."ended_at" is null;--> statement-breakpoint
CREATE TABLE `staff_grant` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`grantee` text NOT NULL,
	`release_id` text,
	`role` text,
	`decisions` text,
	`holder` text,
	`holder_role_id` integer,
	`absence_reason` text,
	`appointed_by` text NOT NULL,
	`appointed_at` text NOT NULL,
	`ends_at` text,
	`revoked_at` text,
	`revoked_by` text,
	`revoke_reason` text,
	FOREIGN KEY (`release_id`) REFERENCES `initiative_release`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`holder_role_id`) REFERENCES `project_role`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `staff_grant_grantee` ON `staff_grant` (`grantee`);--> statement-breakpoint
CREATE TABLE `staff_role` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`email` text NOT NULL,
	`role` text NOT NULL,
	`set_by` text NOT NULL,
	`set_at` text NOT NULL,
	`ended_at` text,
	`ended_by` text
);
--> statement-breakpoint
CREATE INDEX `staff_role_email` ON `staff_role` (`email`);