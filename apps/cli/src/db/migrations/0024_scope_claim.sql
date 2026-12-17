CREATE TABLE `scope_claim` (
	`row_id` integer PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`generation` text NOT NULL,
	`base_sha` text,
	`snapshot` text
);
