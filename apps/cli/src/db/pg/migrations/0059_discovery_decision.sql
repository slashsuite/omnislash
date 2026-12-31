CREATE TABLE "discovery_decision" (
	"release_id" text NOT NULL,
	"version" integer NOT NULL,
	"request_revision" integer NOT NULL,
	"person_id" integer NOT NULL,
	"recorded_at" text NOT NULL,
	"scope" text NOT NULL,
	"answer" text NOT NULL,
	"reason" text,
	"information" text,
	"purpose" text,
	"selected_ids" text,
	CONSTRAINT "discovery_decision_release_id_version_pk" PRIMARY KEY("release_id","version"),
	CONSTRAINT "discovery_versions" CHECK ("discovery_decision"."version" > 0 AND "discovery_decision"."request_revision" > 0),
	CONSTRAINT "discovery_shape" CHECK (
		("discovery_decision"."answer" = 'yes' AND "discovery_decision"."reason" IS NULL AND "discovery_decision"."information" IS NOT NULL
			AND "discovery_decision"."purpose" IS NOT NULL AND "discovery_decision"."selected_ids" IS NOT NULL)
		OR ("discovery_decision"."answer" IN ('no', 'unsure', 'withdrawn') AND "discovery_decision"."reason" IS NOT NULL
			AND "discovery_decision"."information" IS NULL AND "discovery_decision"."purpose" IS NULL AND "discovery_decision"."selected_ids" IS NULL)),
	CONSTRAINT "discovery_text" CHECK (("discovery_decision"."release_id" IS NULL OR (btrim("discovery_decision"."release_id", U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> '')) AND ("discovery_decision"."recorded_at" IS NULL OR (btrim("discovery_decision"."recorded_at", U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> '')) AND ("discovery_decision"."scope" IS NULL OR (btrim("discovery_decision"."scope", U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> '')) AND ("discovery_decision"."reason" IS NULL OR (btrim("discovery_decision"."reason", U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> '')) AND ("discovery_decision"."information" IS NULL OR (btrim("discovery_decision"."information", U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> '')) AND ("discovery_decision"."purpose" IS NULL OR (btrim("discovery_decision"."purpose", U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> '')) AND ("discovery_decision"."selected_ids" IS NULL OR (btrim("discovery_decision"."selected_ids", U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> '')))
);
--> statement-breakpoint
ALTER TABLE "discovery_decision" ADD CONSTRAINT "discovery_decision_release_id_release_intake_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."release_intake"("release_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_decision" ADD CONSTRAINT "discovery_decision_person_id_signin_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."signin_person"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE FUNCTION protect_discovery_decision() RETURNS trigger LANGUAGE plpgsql AS E'
BEGIN
  IF TG_OP <> ''INSERT'' THEN
    RAISE EXCEPTION ''discovery history is permanent''\x3b
  END IF\x3b
  IF NEW.selected_ids IS NOT NULL AND (
    jsonb_array_length(NEW.selected_ids::jsonb) NOT BETWEEN 1 AND 14
    OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(NEW.selected_ids::jsonb)
               WHERE value IS NULL OR value !~ ''^POP-([1-9]|1[0-4])$'')
    OR (SELECT count(DISTINCT value) FROM jsonb_array_elements_text(NEW.selected_ids::jsonb))
       <> jsonb_array_length(NEW.selected_ids::jsonb)
  ) THEN
    RAISE EXCEPTION ''invalid discovery selection''\x3b
  END IF\x3b
  RETURN NEW\x3b
END\x3b';
--> statement-breakpoint
CREATE TRIGGER discovery_history BEFORE INSERT OR UPDATE OR DELETE ON discovery_decision
FOR EACH ROW EXECUTE FUNCTION protect_discovery_decision();
