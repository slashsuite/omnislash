CREATE TABLE `deploy_smoke` (
	`target` text NOT NULL,
	`sha` text NOT NULL,
	`result` text NOT NULL,
	`failed_step` text,
	`report` text,
	`at` text NOT NULL,
	PRIMARY KEY(`target`, `sha`)
);
