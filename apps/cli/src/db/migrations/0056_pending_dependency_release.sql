CREATE TABLE `pending_dependency_release` (
	`team` text NOT NULL,
	`target` text NOT NULL,
	`source` text NOT NULL,
	`project` text NOT NULL,
	`source_project` text,
	`source_team` text,
	`close_occurrence` text NOT NULL,
	`queue_at` text NOT NULL,
	PRIMARY KEY(`team`, `target`),
	FOREIGN KEY (`team`) REFERENCES `project_group`(`name`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target`) REFERENCES `item`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source`) REFERENCES `item`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `pending_release_queue` ON `pending_dependency_release` (`team`,`queue_at`,`target`);--> statement-breakpoint
CREATE INDEX `pending_release_source` ON `pending_dependency_release` (`source`);--> statement-breakpoint
CREATE TRIGGER release_item AFTER UPDATE OF project_id, status, closed_at ON item
BEGIN
  DELETE FROM pending_dependency_release
  WHERE (source = NEW.id OR target = NEW.id) AND OLD.project_id IS NOT NEW.project_id;
  DELETE FROM pending_dependency_release
  WHERE (OLD.closed_at IS NOT NULL OR OLD.status IN ('done','merged','archived'))
    AND NEW.closed_at IS NULL AND NEW.status NOT IN ('done','merged','archived')
    AND (source = NEW.id OR target = NEW.id OR target IN
      (SELECT to_item FROM item_link WHERE from_item = NEW.id AND rel_type = 'blocks' AND to_item <> NEW.id));
END;
--> statement-breakpoint
CREATE TRIGGER release_team AFTER UPDATE OF group_name ON project
WHEN OLD.group_name IS NOT NEW.group_name
BEGIN
  DELETE FROM pending_dependency_release WHERE project = NEW.id OR source_project = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER release_insert AFTER INSERT ON item_link
WHEN NEW.rel_type = 'blocks' AND NEW.from_item <> NEW.to_item
BEGIN
  -- INSERT OR REPLACE may omit the delete trigger. A successful insert of
  -- the original edge is a recreation, even when that blocker is finished.
  DELETE FROM pending_dependency_release WHERE target = NEW.to_item AND (source = NEW.from_item OR EXISTS
    (SELECT 1 FROM item WHERE id = NEW.from_item AND closed_at IS NULL AND status NOT IN ('done','merged','archived')));
END;
--> statement-breakpoint
CREATE TRIGGER release_delete AFTER DELETE ON item_link WHEN OLD.rel_type = 'blocks'
BEGIN
  DELETE FROM pending_dependency_release WHERE source = OLD.from_item AND target = OLD.to_item;
END;
--> statement-breakpoint
CREATE TRIGGER release_replace AFTER UPDATE ON item_link
WHEN OLD.from_item <> NEW.from_item OR OLD.to_item <> NEW.to_item OR OLD.rel_type <> NEW.rel_type
BEGIN
  DELETE FROM pending_dependency_release
    WHERE OLD.rel_type = 'blocks' AND source = OLD.from_item AND target = OLD.to_item;
  DELETE FROM pending_dependency_release
    WHERE NEW.rel_type = 'blocks' AND NEW.from_item <> NEW.to_item AND target = NEW.to_item
      AND (source = NEW.from_item OR EXISTS
        (SELECT 1 FROM item WHERE id = NEW.from_item AND closed_at IS NULL AND status NOT IN ('done','merged','archived')));
END;
--> statement-breakpoint
-- REPLACE can change membership without an UPDATE. Keep same-team edits.
CREATE TRIGGER release_project_insert AFTER INSERT ON project
BEGIN
  DELETE FROM pending_dependency_release
    WHERE (project = NEW.id AND team IS NOT NEW.group_name)
       OR (source_project = NEW.id AND source_team IS NOT NEW.group_name);
END;
