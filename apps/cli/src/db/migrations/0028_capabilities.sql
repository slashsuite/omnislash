CREATE TABLE `capability` (
	`key` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`provider_kind` text NOT NULL,
	`provider` text,
	`state` text NOT NULL,
	`proposal_initiative` text,
	`proposal_by` text,
	`proposal_on` text,
	`recorded_by` text NOT NULL,
	`recorded_on` text NOT NULL,
	`updated_by` text,
	`updated_on` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `capability_need` (
	`id` integer PRIMARY KEY NOT NULL,
	`capability` text NOT NULL,
	`initiative` text NOT NULL,
	`release` text NOT NULL,
	`recorded_by` text NOT NULL,
	`recorded_on` text NOT NULL,
	`confirmed_by` text,
	`confirmed_on` text,
	`confirmed_stage` text,
	FOREIGN KEY (`capability`) REFERENCES `capability`(`key`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_capability_need` ON `capability_need` (`capability`,`initiative`,`release`);