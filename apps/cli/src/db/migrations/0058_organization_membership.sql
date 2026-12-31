CREATE TABLE `organization` (
	`key` text PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	CONSTRAINT "organization_fields" CHECK(trim("organization"."key") <> '' AND trim("organization"."display_name") <> ''),
	CONSTRAINT "organization_text" CHECK(("organization"."key" IS NULL OR (typeof("organization"."key") = 'text' AND instr("organization"."key", char(0)) = 0)) AND ("organization"."display_name" IS NULL OR (typeof("organization"."display_name") = 'text' AND instr("organization"."display_name", char(0)) = 0)))
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `organization_membership` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_key` text NOT NULL,
	`person_id` integer NOT NULL,
	`issuer` text NOT NULL,
	`subject` text NOT NULL,
	`created_at` text NOT NULL,
	`removed_at` text,
	FOREIGN KEY (`organization_key`) REFERENCES `organization`(`key`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`person_id`) REFERENCES `signin_person`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`issuer`,`subject`) REFERENCES `work_identity`(`issuer`,`subject`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "membership_fields" CHECK(trim("organization_membership"."id") <> '' AND trim("organization_membership"."created_at") <> '' AND trim("organization_membership"."removed_at") <> ''),
	CONSTRAINT "organization_membership_text" CHECK(("organization_membership"."id" IS NULL OR (typeof("organization_membership"."id") = 'text' AND instr("organization_membership"."id", char(0)) = 0)) AND ("organization_membership"."organization_key" IS NULL OR (typeof("organization_membership"."organization_key") = 'text' AND instr("organization_membership"."organization_key", char(0)) = 0)) AND ("organization_membership"."issuer" IS NULL OR (typeof("organization_membership"."issuer") = 'text' AND instr("organization_membership"."issuer", char(0)) = 0)) AND ("organization_membership"."subject" IS NULL OR (typeof("organization_membership"."subject") = 'text' AND instr("organization_membership"."subject", char(0)) = 0)) AND ("organization_membership"."created_at" IS NULL OR (typeof("organization_membership"."created_at") = 'text' AND instr("organization_membership"."created_at", char(0)) = 0)) AND ("organization_membership"."removed_at" IS NULL OR (typeof("organization_membership"."removed_at") = 'text' AND instr("organization_membership"."removed_at", char(0)) = 0)))
) WITHOUT ROWID;
--> statement-breakpoint
CREATE UNIQUE INDEX `membership_active` ON `organization_membership` (`organization_key`,`person_id`) WHERE "organization_membership"."removed_at" IS NULL;--> statement-breakpoint
CREATE TABLE `work_identity` (
	`issuer` text NOT NULL,
	`subject` text NOT NULL,
	`person_id` integer NOT NULL,
	`work_verified_at` text NOT NULL,
	`disabled_at` text,
	PRIMARY KEY(`issuer`, `subject`),
	FOREIGN KEY (`person_id`) REFERENCES `signin_person`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`issuer`,`subject`) REFERENCES `signin_identity`(`issuer`,`subject`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "work_google" CHECK("work_identity"."issuer" = 'https://accounts.google.com'),
	CONSTRAINT "work_verification" CHECK(trim("work_identity"."work_verified_at") <> '' AND trim("work_identity"."disabled_at") <> ''),
	CONSTRAINT "work_identity_text" CHECK(("work_identity"."issuer" IS NULL OR (typeof("work_identity"."issuer") = 'text' AND instr("work_identity"."issuer", char(0)) = 0)) AND ("work_identity"."subject" IS NULL OR (typeof("work_identity"."subject") = 'text' AND instr("work_identity"."subject", char(0)) = 0)) AND ("work_identity"."work_verified_at" IS NULL OR (typeof("work_identity"."work_verified_at") = 'text' AND instr("work_identity"."work_verified_at", char(0)) = 0)) AND ("work_identity"."disabled_at" IS NULL OR (typeof("work_identity"."disabled_at") = 'text' AND instr("work_identity"."disabled_at", char(0)) = 0)))
) WITHOUT ROWID;
--> statement-breakpoint
-- WITHOUT ROWID and explicit collision checks cover REPLACE even when delete triggers are off.
CREATE TRIGGER organization_insert BEFORE INSERT ON organization
WHEN EXISTS (SELECT 1 FROM organization WHERE key = NEW.key)
BEGIN
  SELECT RAISE(ABORT, 'invalid or duplicate organization');
END;
--> statement-breakpoint
CREATE TRIGGER organization_update BEFORE UPDATE ON organization
WHEN OLD.key IS NOT NEW.key
BEGIN
  SELECT RAISE(ABORT, 'organization history is permanent');
END;
--> statement-breakpoint
CREATE TRIGGER organization_delete BEFORE DELETE ON organization
BEGIN
  SELECT RAISE(ABORT, 'organization history is permanent');
END;
--> statement-breakpoint
CREATE TRIGGER work_identity_insert BEFORE INSERT ON work_identity
WHEN EXISTS (SELECT 1 FROM work_identity WHERE issuer = NEW.issuer AND subject = NEW.subject)
  OR NOT EXISTS (
    SELECT 1 FROM signin_identity i JOIN signin_person p ON p.id = i.person_id
    WHERE i.issuer = NEW.issuer AND i.subject = NEW.subject AND i.person_id = NEW.person_id
      AND i.revoked_at IS NULL AND p.google_sub <> 'jasper-smoke'
      AND NOT EXISTS (SELECT 1 FROM signin_person other
                      WHERE other.google_sub = NEW.subject AND other.id <> NEW.person_id)
  )
BEGIN
  SELECT RAISE(ABORT, 'invalid or duplicate work_identity');
END;
--> statement-breakpoint
CREATE TRIGGER work_identity_update BEFORE UPDATE ON work_identity
WHEN OLD.issuer IS NOT NEW.issuer
  OR OLD.subject IS NOT NEW.subject
  OR OLD.person_id IS NOT NEW.person_id
  OR OLD.work_verified_at IS NOT NEW.work_verified_at
  OR (OLD.disabled_at IS NOT NULL AND OLD.disabled_at IS NOT NEW.disabled_at)
BEGIN
  SELECT RAISE(ABORT, 'work_identity history is permanent');
END;
--> statement-breakpoint
CREATE TRIGGER work_identity_delete BEFORE DELETE ON work_identity
BEGIN
  SELECT RAISE(ABORT, 'work_identity history is permanent');
END;
--> statement-breakpoint
CREATE TRIGGER organization_membership_insert BEFORE INSERT ON organization_membership
WHEN EXISTS (SELECT 1 FROM organization_membership WHERE id = NEW.id)
  OR (NEW.removed_at IS NULL AND EXISTS (SELECT 1 FROM organization_membership
      WHERE organization_key = NEW.organization_key AND person_id = NEW.person_id AND removed_at IS NULL))
  OR NOT EXISTS (
    SELECT 1 FROM signin_identity i JOIN signin_person p ON p.id = i.person_id
    WHERE i.issuer = NEW.issuer AND i.subject = NEW.subject AND i.person_id = NEW.person_id
      AND i.revoked_at IS NULL AND p.google_sub <> 'jasper-smoke'
      AND NOT EXISTS (SELECT 1 FROM signin_person other
                      WHERE other.google_sub = NEW.subject AND other.id <> NEW.person_id)
  )
  OR NOT EXISTS (
    SELECT 1 FROM work_identity w
    WHERE w.issuer = NEW.issuer AND w.subject = NEW.subject AND w.person_id = NEW.person_id
      AND w.disabled_at IS NULL
  )
BEGIN
  SELECT RAISE(ABORT, 'invalid or duplicate organization_membership');
END;
--> statement-breakpoint
CREATE TRIGGER organization_membership_update BEFORE UPDATE ON organization_membership
WHEN OLD.id IS NOT NEW.id
  OR OLD.organization_key IS NOT NEW.organization_key
  OR OLD.person_id IS NOT NEW.person_id
  OR OLD.issuer IS NOT NEW.issuer
  OR OLD.subject IS NOT NEW.subject
  OR OLD.created_at IS NOT NEW.created_at
  OR (OLD.removed_at IS NOT NULL AND OLD.removed_at IS NOT NEW.removed_at)
BEGIN
  SELECT RAISE(ABORT, 'organization_membership history is permanent');
END;
--> statement-breakpoint
CREATE TRIGGER organization_membership_delete BEFORE DELETE ON organization_membership
BEGIN
  SELECT RAISE(ABORT, 'organization_membership history is permanent');
END;
