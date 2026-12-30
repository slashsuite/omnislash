CREATE TABLE `signin_identity` (
	`issuer` text NOT NULL,
	`subject` text NOT NULL,
	`person_id` integer NOT NULL,
	`verified_email` text NOT NULL,
	`verified_at` text NOT NULL,
	`revoked_at` text,
	PRIMARY KEY(`issuer`, `subject`),
	FOREIGN KEY (`person_id`) REFERENCES `signin_person`(`id`) ON UPDATE restrict ON DELETE restrict,
	CONSTRAINT "signin_identity_issuer" CHECK(trim("signin_identity"."issuer") <> '' AND "signin_identity"."issuer" <> 'accounts.google.com'),
	CONSTRAINT "signin_identity_subject" CHECK(trim("signin_identity"."subject") <> '' AND "signin_identity"."subject" <> 'jasper-smoke'),
	CONSTRAINT "signin_identity_email" CHECK(trim("signin_identity"."verified_email") <> ''),
	CONSTRAINT "signin_identity_text" CHECK(("signin_identity"."issuer" IS NULL OR (typeof("signin_identity"."issuer") = 'text' AND instr("signin_identity"."issuer", char(0)) = 0)) AND ("signin_identity"."subject" IS NULL OR (typeof("signin_identity"."subject") = 'text' AND instr("signin_identity"."subject", char(0)) = 0)) AND ("signin_identity"."verified_email" IS NULL OR (typeof("signin_identity"."verified_email") = 'text' AND instr("signin_identity"."verified_email", char(0)) = 0)) AND ("signin_identity"."verified_at" IS NULL OR (typeof("signin_identity"."verified_at") = 'text' AND instr("signin_identity"."verified_at", char(0)) = 0)) AND ("signin_identity"."revoked_at" IS NULL OR (typeof("signin_identity"."revoked_at") = 'text' AND instr("signin_identity"."revoked_at", char(0)) = 0)))
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX `signin_identity_person` ON `signin_identity` (`person_id`);--> statement-breakpoint
-- REPLACE can skip DELETE triggers. WITHOUT ROWID makes this the only collision key.
CREATE TRIGGER signin_identity_collision BEFORE INSERT ON signin_identity
WHEN EXISTS (SELECT 1 FROM signin_identity WHERE issuer = NEW.issuer AND subject = NEW.subject)
BEGIN
  SELECT RAISE(ABORT, 'sign-in identity already reserved');
END;
--> statement-breakpoint
CREATE TRIGGER signin_identity_binding BEFORE UPDATE ON signin_identity
WHEN OLD.issuer IS NOT NEW.issuer OR OLD.subject IS NOT NEW.subject OR OLD.person_id IS NOT NEW.person_id
BEGIN
  SELECT RAISE(ABORT, 'sign-in identity binding is permanent');
END;
--> statement-breakpoint
CREATE TRIGGER signin_identity_delete BEFORE DELETE ON signin_identity
BEGIN
  SELECT RAISE(ABORT, 'revoke the sign-in identity instead');
END;
