CREATE TABLE "organization" (
	"key" text PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	CONSTRAINT "organization_fields" CHECK (trim("organization"."key") <> '' AND trim("organization"."display_name") <> '')
);
--> statement-breakpoint
CREATE TABLE "organization_membership" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_key" text NOT NULL,
	"person_id" integer NOT NULL,
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"created_at" text NOT NULL,
	"removed_at" text,
	CONSTRAINT "membership_fields" CHECK (trim("organization_membership"."id") <> '' AND trim("organization_membership"."created_at") <> '' AND trim("organization_membership"."removed_at") <> '')
);
--> statement-breakpoint
CREATE TABLE "work_identity" (
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"person_id" integer NOT NULL,
	"work_verified_at" text NOT NULL,
	"disabled_at" text,
	CONSTRAINT "work_identity_issuer_subject_pk" PRIMARY KEY("issuer","subject"),
	CONSTRAINT "work_google" CHECK ("work_identity"."issuer" = 'https://accounts.google.com'),
	CONSTRAINT "work_verification" CHECK (trim("work_identity"."work_verified_at") <> '' AND trim("work_identity"."disabled_at") <> '')
);
--> statement-breakpoint
ALTER TABLE "organization_membership" ADD CONSTRAINT "organization_membership_organization_key_organization_key_fk" FOREIGN KEY ("organization_key") REFERENCES "public"."organization"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_membership" ADD CONSTRAINT "organization_membership_person_id_signin_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."signin_person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_membership" ADD CONSTRAINT "membership_work" FOREIGN KEY ("issuer","subject") REFERENCES "public"."work_identity"("issuer","subject") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_identity" ADD CONSTRAINT "work_identity_person_id_signin_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."signin_person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_identity" ADD CONSTRAINT "work_reservation" FOREIGN KEY ("issuer","subject") REFERENCES "public"."signin_identity"("issuer","subject") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "membership_active" ON "organization_membership" USING btree ("organization_key","person_id") WHERE "organization_membership"."removed_at" IS NULL;
--> statement-breakpoint
CREATE FUNCTION check_work_owner() RETURNS trigger LANGUAGE plpgsql AS E'
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM signin_identity i JOIN signin_person p ON p.id = i.person_id
    WHERE i.issuer = NEW.issuer AND i.subject = NEW.subject AND i.person_id = NEW.person_id
      AND i.revoked_at IS NULL AND p.google_sub <> ''jasper-smoke''
      AND NOT EXISTS (SELECT 1 FROM signin_person other
                      WHERE other.google_sub = NEW.subject AND other.id <> NEW.person_id)
    FOR SHARE OF i, p
  ) THEN
    RAISE EXCEPTION ''active reservation required for work owner''\x3b
  END IF\x3b
  IF TG_TABLE_NAME = ''organization_membership'' AND NOT EXISTS (
    SELECT 1 FROM work_identity w
    WHERE w.issuer = NEW.issuer AND w.subject = NEW.subject AND w.person_id = NEW.person_id
      AND w.disabled_at IS NULL
    FOR SHARE
  ) THEN
    RAISE EXCEPTION ''active work verification required''\x3b
  END IF\x3b
  RETURN NEW\x3b
END\x3b';
--> statement-breakpoint
CREATE FUNCTION protect_organization() RETURNS trigger LANGUAGE plpgsql AS E'
BEGIN
  IF TG_OP = ''DELETE'' OR OLD.key IS DISTINCT FROM NEW.key THEN
    RAISE EXCEPTION ''organization history is permanent''\x3b
  END IF\x3b
  RETURN NEW\x3b
END\x3b';
--> statement-breakpoint
CREATE TRIGGER organization_history BEFORE UPDATE OR DELETE ON organization
FOR EACH ROW EXECUTE FUNCTION protect_organization();
--> statement-breakpoint
CREATE TRIGGER work_identity_owner BEFORE INSERT ON work_identity
FOR EACH ROW EXECUTE FUNCTION check_work_owner();
--> statement-breakpoint
CREATE FUNCTION protect_work_identity() RETURNS trigger LANGUAGE plpgsql AS E'
BEGIN
  IF TG_OP = ''DELETE'' OR OLD.issuer IS DISTINCT FROM NEW.issuer
     OR OLD.subject IS DISTINCT FROM NEW.subject
     OR OLD.person_id IS DISTINCT FROM NEW.person_id
     OR OLD.work_verified_at IS DISTINCT FROM NEW.work_verified_at
     OR (OLD.disabled_at IS NOT NULL AND OLD.disabled_at IS DISTINCT FROM NEW.disabled_at) THEN
    RAISE EXCEPTION ''work_identity history is permanent''\x3b
  END IF\x3b
  RETURN NEW\x3b
END\x3b';
--> statement-breakpoint
CREATE TRIGGER work_identity_history BEFORE UPDATE OR DELETE ON work_identity
FOR EACH ROW EXECUTE FUNCTION protect_work_identity();
--> statement-breakpoint
CREATE TRIGGER organization_membership_owner BEFORE INSERT ON organization_membership
FOR EACH ROW EXECUTE FUNCTION check_work_owner();
--> statement-breakpoint
CREATE FUNCTION protect_organization_membership() RETURNS trigger LANGUAGE plpgsql AS E'
BEGIN
  IF TG_OP = ''DELETE'' OR OLD.id IS DISTINCT FROM NEW.id
     OR OLD.organization_key IS DISTINCT FROM NEW.organization_key
     OR OLD.person_id IS DISTINCT FROM NEW.person_id
     OR OLD.issuer IS DISTINCT FROM NEW.issuer
     OR OLD.subject IS DISTINCT FROM NEW.subject
     OR OLD.created_at IS DISTINCT FROM NEW.created_at
     OR (OLD.removed_at IS NOT NULL AND OLD.removed_at IS DISTINCT FROM NEW.removed_at) THEN
    RAISE EXCEPTION ''organization_membership history is permanent''\x3b
  END IF\x3b
  RETURN NEW\x3b
END\x3b';
--> statement-breakpoint
CREATE TRIGGER organization_membership_history BEFORE UPDATE OR DELETE ON organization_membership
FOR EACH ROW EXECUTE FUNCTION protect_organization_membership();
