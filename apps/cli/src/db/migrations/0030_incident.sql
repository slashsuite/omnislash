CREATE TABLE `incident` (
	`ref` text PRIMARY KEY NOT NULL,
	`received_at` text NOT NULL,
	`source` text NOT NULL,
	`raised_by` text NOT NULL,
	`alert_key` text,
	`detail_state` text NOT NULL,
	`detail_hold_id` text
);
--> statement-breakpoint
CREATE TABLE `incident_detail` (
	`ref` text PRIMARY KEY NOT NULL,
	`body` text NOT NULL,
	`saved_at` text NOT NULL,
	FOREIGN KEY (`ref`) REFERENCES `incident`(`ref`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `mail_outbox` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`ref` text NOT NULL,
	`to_email` text NOT NULL,
	`created_at` text NOT NULL,
	`claimed_at` text,
	`claim_token` text,
	`sent_at` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text
);
--> statement-breakpoint
CREATE TABLE `needs_you` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`person_email` text NOT NULL,
	`kind` text NOT NULL,
	`ref` text NOT NULL,
	`created_at` text NOT NULL,
	`done_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `needs_you_person_kind_ref` ON `needs_you` (`person_email`,`kind`,`ref`);