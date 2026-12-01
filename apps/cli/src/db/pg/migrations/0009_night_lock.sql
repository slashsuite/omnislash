CREATE TABLE "night_lock" (
	"user" text PRIMARY KEY NOT NULL,
	"until_at" text NOT NULL,
	"started_at" text NOT NULL,
	"started_host" text NOT NULL,
	"ended_at" text,
	"end_reason" text
);
