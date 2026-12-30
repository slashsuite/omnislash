CREATE TABLE "pending_dependency_release" (
	"team" text NOT NULL,
	"target" text NOT NULL,
	"source" text NOT NULL,
	"project" text NOT NULL,
	"source_project" text,
	"source_team" text,
	"close_occurrence" text NOT NULL,
	"queue_at" text NOT NULL,
	CONSTRAINT "pending_dependency_release_team_target_pk" PRIMARY KEY("team","target")
);
--> statement-breakpoint
ALTER TABLE "pending_dependency_release" ADD CONSTRAINT "pending_dependency_release_team_project_group_name_fk" FOREIGN KEY ("team") REFERENCES "public"."project_group"("name") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_dependency_release" ADD CONSTRAINT "pending_dependency_release_target_item_id_fk" FOREIGN KEY ("target") REFERENCES "public"."item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_dependency_release" ADD CONSTRAINT "pending_dependency_release_source_item_id_fk" FOREIGN KEY ("source") REFERENCES "public"."item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pending_release_queue" ON "pending_dependency_release" USING btree ("team","queue_at","target");--> statement-breakpoint
CREATE INDEX "pending_release_source" ON "pending_dependency_release" USING btree ("source");--> statement-breakpoint
-- Each chunk is one SQL statement. Use PostgreSQL escape strings for
-- PL/pgSQL so only the outer statement has a literal terminator (\x3b).
CREATE FUNCTION invalidate_release_edge() RETURNS trigger LANGUAGE plpgsql AS E'
BEGIN
  IF TG_OP = ''UPDATE'' AND (OLD.from_item, OLD.to_item, OLD.rel_type) = (NEW.from_item, NEW.to_item, NEW.rel_type)
    THEN RETURN NULL\x3b END IF\x3b
  IF OLD.rel_type IS DISTINCT FROM ''blocks'' AND NEW.rel_type IS DISTINCT FROM ''blocks''
    THEN RETURN NULL\x3b END IF\x3b

  -- FK key-share permits a concurrent status change. Even an apparently
  -- finished blocker must serialize with reopen. Read again after any wait.
  PERFORM id FROM item WHERE id IN (OLD.from_item, OLD.to_item, NEW.from_item, NEW.to_item)
    ORDER BY id FOR NO KEY UPDATE\x3b
  IF OLD.rel_type = ''blocks'' THEN
    DELETE FROM pending_dependency_release WHERE source = OLD.from_item AND target = OLD.to_item\x3b
  END IF\x3b
  IF NEW.rel_type = ''blocks'' AND NEW.from_item <> NEW.to_item AND EXISTS
    (SELECT 1 FROM item WHERE id = NEW.from_item AND closed_at IS NULL AND status NOT IN (''done'',''merged'',''archived''))
  THEN
    DELETE FROM pending_dependency_release WHERE target = NEW.to_item\x3b
  END IF\x3b
  RETURN NULL\x3b
END\x3b
';
--> statement-breakpoint
CREATE TRIGGER release_edge AFTER INSERT OR UPDATE OR DELETE ON item_link
FOR EACH ROW EXECUTE FUNCTION invalidate_release_edge();
--> statement-breakpoint
CREATE FUNCTION invalidate_release_item() RETURNS trigger LANGUAGE plpgsql AS E'
DECLARE targets text[]\x3b
BEGIN
  -- UPDATE already locked the blocker. Discover links with a fresh snapshot.
  IF (OLD.closed_at IS NOT NULL OR OLD.status IN (''done'',''merged'',''archived''))
    AND NEW.closed_at IS NULL AND NEW.status NOT IN (''done'',''merged'',''archived'') THEN
    SELECT array_agg(to_item) INTO targets FROM item_link
      WHERE from_item = NEW.id AND rel_type = ''blocks'' AND to_item <> NEW.id\x3b
    PERFORM id FROM item WHERE id = ANY(targets) ORDER BY id FOR NO KEY UPDATE\x3b
    DELETE FROM pending_dependency_release WHERE source = NEW.id OR target = NEW.id OR target = ANY(targets)\x3b
  ELSIF OLD.project_id IS DISTINCT FROM NEW.project_id THEN
    DELETE FROM pending_dependency_release WHERE source = NEW.id OR target = NEW.id\x3b
  END IF\x3b
  RETURN NULL\x3b
END\x3b
';
--> statement-breakpoint
CREATE TRIGGER release_item AFTER UPDATE OF project_id, status, closed_at ON item
FOR EACH ROW EXECUTE FUNCTION invalidate_release_item();
--> statement-breakpoint
CREATE FUNCTION invalidate_release_team() RETURNS trigger LANGUAGE plpgsql AS E'
BEGIN
  DELETE FROM pending_dependency_release WHERE project = NEW.id OR source_project = NEW.id\x3b
  RETURN NULL\x3b
END\x3b
';
--> statement-breakpoint
CREATE TRIGGER release_team AFTER UPDATE OF group_name ON project
FOR EACH ROW WHEN (OLD.group_name IS DISTINCT FROM NEW.group_name) EXECUTE FUNCTION invalidate_release_team();
