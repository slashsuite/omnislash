CREATE TABLE "flake_hold" (
	"machine" text PRIMARY KEY NOT NULL,
	"aliases" text DEFAULT '' NOT NULL,
	"reason" text NOT NULL,
	"set_by" text NOT NULL,
	"set_at" text NOT NULL
);
