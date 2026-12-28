CREATE TABLE `snapshot_signature` (
	`snapshot_id` text NOT NULL,
	`decision` text NOT NULL,
	`person_id` integer NOT NULL,
	`signed_at` text NOT NULL,
	`key_id` text NOT NULL,
	`record_version` text NOT NULL,
	`hmac` text NOT NULL,
	PRIMARY KEY(`snapshot_id`, `decision`),
	FOREIGN KEY (`snapshot_id`) REFERENCES `package_snapshot`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`person_id`) REFERENCES `signin_person`(`id`) ON UPDATE no action ON DELETE no action
);
