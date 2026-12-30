CREATE TABLE "signin_identity" (
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"person_id" integer NOT NULL,
	"verified_email" text NOT NULL,
	"verified_at" text NOT NULL,
	"revoked_at" text,
	CONSTRAINT "signin_identity_issuer_subject_pk" PRIMARY KEY("issuer","subject"),
	CONSTRAINT "signin_identity_issuer" CHECK (trim("signin_identity"."issuer") <> '' AND "signin_identity"."issuer" <> 'accounts.google.com'),
	CONSTRAINT "signin_identity_subject" CHECK (trim("signin_identity"."subject") <> '' AND "signin_identity"."subject" <> 'jasper-smoke'),
	CONSTRAINT "signin_identity_email" CHECK (trim("signin_identity"."verified_email") <> '')
);
--> statement-breakpoint
ALTER TABLE "signin_identity" ADD CONSTRAINT "signin_identity_person_id_signin_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."signin_person"("id") ON DELETE restrict ON UPDATE restrict;--> statement-breakpoint
CREATE INDEX "signin_identity_person" ON "signin_identity" USING btree ("person_id");--> statement-breakpoint
CREATE FUNCTION protect_signin_identity() RETURNS trigger LANGUAGE plpgsql AS E'
BEGIN
  IF TG_OP = ''DELETE'' OR (OLD.issuer, OLD.subject, OLD.person_id)
      IS DISTINCT FROM (NEW.issuer, NEW.subject, NEW.person_id) THEN
    RAISE EXCEPTION ''sign-in identity binding is permanent''\x3b
  END IF\x3b
  RETURN NEW\x3b
END\x3b';
--> statement-breakpoint
CREATE TRIGGER signin_identity_binding BEFORE UPDATE OR DELETE ON signin_identity
FOR EACH ROW EXECUTE FUNCTION protect_signin_identity();
