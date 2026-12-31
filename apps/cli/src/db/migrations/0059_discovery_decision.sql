CREATE TABLE `discovery_decision` (
	`release_id` text NOT NULL,
	`version` integer NOT NULL,
	`request_revision` integer NOT NULL,
	`person_id` integer NOT NULL,
	`recorded_at` text NOT NULL,
	`scope` text NOT NULL,
	`answer` text NOT NULL,
	`reason` text,
	`information` text,
	`purpose` text,
	`selected_ids` text,
	PRIMARY KEY(`release_id`, `version`),
	FOREIGN KEY (`release_id`) REFERENCES `release_intake`(`release_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`person_id`) REFERENCES `signin_person`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "discovery_versions" CHECK(typeof("discovery_decision"."version") = 'integer' AND typeof("discovery_decision"."request_revision") = 'integer'
		AND "discovery_decision"."version" BETWEEN 1 AND 2147483647 AND "discovery_decision"."request_revision" BETWEEN 1 AND 2147483647),
	CONSTRAINT "discovery_shape" CHECK(
		("discovery_decision"."answer" = 'yes' AND "discovery_decision"."reason" IS NULL AND "discovery_decision"."information" IS NOT NULL
			AND "discovery_decision"."purpose" IS NOT NULL AND "discovery_decision"."selected_ids" IS NOT NULL)
		OR ("discovery_decision"."answer" IN ('no', 'unsure', 'withdrawn') AND "discovery_decision"."reason" IS NOT NULL
			AND "discovery_decision"."information" IS NULL AND "discovery_decision"."purpose" IS NULL AND "discovery_decision"."selected_ids" IS NULL)),
	CONSTRAINT "discovery_text" CHECK(("discovery_decision"."release_id" IS NULL OR (typeof("discovery_decision"."release_id") = 'text' AND instr("discovery_decision"."release_id", char(0)) = 0
				AND trim("discovery_decision"."release_id", char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)) <> '')) AND ("discovery_decision"."recorded_at" IS NULL OR (typeof("discovery_decision"."recorded_at") = 'text' AND instr("discovery_decision"."recorded_at", char(0)) = 0
				AND trim("discovery_decision"."recorded_at", char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)) <> '')) AND ("discovery_decision"."scope" IS NULL OR (typeof("discovery_decision"."scope") = 'text' AND instr("discovery_decision"."scope", char(0)) = 0
				AND trim("discovery_decision"."scope", char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)) <> '')) AND ("discovery_decision"."reason" IS NULL OR (typeof("discovery_decision"."reason") = 'text' AND instr("discovery_decision"."reason", char(0)) = 0
				AND trim("discovery_decision"."reason", char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)) <> '')) AND ("discovery_decision"."information" IS NULL OR (typeof("discovery_decision"."information") = 'text' AND instr("discovery_decision"."information", char(0)) = 0
				AND trim("discovery_decision"."information", char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)) <> '')) AND ("discovery_decision"."purpose" IS NULL OR (typeof("discovery_decision"."purpose") = 'text' AND instr("discovery_decision"."purpose", char(0)) = 0
				AND trim("discovery_decision"."purpose", char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)) <> '')) AND ("discovery_decision"."selected_ids" IS NULL OR (typeof("discovery_decision"."selected_ids") = 'text' AND instr("discovery_decision"."selected_ids", char(0)) = 0
				AND trim("discovery_decision"."selected_ids", char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)) <> '')))
) WITHOUT ROWID;
--> statement-breakpoint
-- REPLACE can bypass delete triggers. Reject collisions before conflict handling.
CREATE TRIGGER discovery_insert BEFORE INSERT ON discovery_decision
BEGIN
  SELECT RAISE(ABORT, 'duplicate discovery version') WHERE EXISTS (
    SELECT 1 FROM discovery_decision WHERE release_id = NEW.release_id AND version = NEW.version
  );
  SELECT RAISE(ABORT, 'invalid discovery selection') WHERE NEW.selected_ids IS NOT NULL AND (
    NOT json_valid(NEW.selected_ids) OR json_type(NEW.selected_ids) <> 'array'
    OR json_array_length(NEW.selected_ids) NOT BETWEEN 1 AND 14
    OR EXISTS (
      SELECT 1 FROM json_each(NEW.selected_ids)
      WHERE type <> 'text' OR value NOT GLOB 'POP-[1-9]' AND value NOT GLOB 'POP-1[0-4]'
        OR instr(value, char(0)) > 0
    )
    OR (SELECT count(DISTINCT value) FROM json_each(NEW.selected_ids)) <> json_array_length(NEW.selected_ids)
  );
END;
--> statement-breakpoint
CREATE TRIGGER discovery_update BEFORE UPDATE ON discovery_decision
BEGIN
  SELECT RAISE(ABORT, 'discovery history is permanent');
END;
--> statement-breakpoint
CREATE TRIGGER discovery_delete BEFORE DELETE ON discovery_decision
BEGIN
  SELECT RAISE(ABORT, 'discovery history is permanent');
END;
