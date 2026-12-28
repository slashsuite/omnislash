\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog;

-- Pass values as literals across the dollar-quoted block boundary.
SELECT set_config('bootstrap.database', :'expected_db', true),
       set_config('bootstrap.login', :'app_role', true);

DO $bootstrap$
DECLARE
  db pg_database%ROWTYPE;
  app pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO STRICT db FROM pg_database WHERE datname = current_database();
  IF db.datname::text <> current_setting('bootstrap.database')
     OR db.datname IN ('postgres', 'template0', 'template1') OR db.datistemplate THEN
    RAISE EXCEPTION 'unexpected or protected database';
  END IF;

  SELECT * INTO app FROM pg_roles WHERE rolname::text = current_setting('bootstrap.login');
  -- A dedicated login needs no memberships, including SET ROLE paths.
  IF NOT FOUND OR NOT app.rolcanlogin OR app.rolsuper OR app.rolcreatedb
     OR app.rolcreaterole OR app.rolreplication OR app.rolbypassrls
     OR app.oid = db.datdba OR app.oid = (SELECT nspowner FROM pg_namespace WHERE nspname = 'public')
     OR EXISTS (SELECT FROM pg_auth_members WHERE member = app.oid OR roleid = app.oid) THEN
    RAISE EXCEPTION 'expected a pre-created restricted login';
  END IF;

  -- Do not silently preserve other logins' explicit access.
  IF EXISTS (SELECT FROM aclexplode(db.datacl)
             WHERE grantee NOT IN (0, db.datdba, app.oid))
     OR EXISTS (SELECT FROM pg_namespace n, aclexplode(n.nspacl)
                WHERE n.nspname = 'public' AND grantee NOT IN (0, n.nspowner, app.oid)) THEN
    RAISE EXCEPTION 'unexpected database or schema grants';
  END IF;

  -- Allow a repeat with only the two extensions and their member objects.
  IF EXISTS (SELECT FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('information_schema', 'public'))
     OR EXISTS (SELECT FROM pg_extension WHERE extname <> 'plpgsql'
                AND (extname NOT IN ('unaccent', 'pg_trgm') OR extnamespace <> 'public'::regnamespace))
     OR EXISTS (SELECT FROM pg_largeobject_metadata)
     OR EXISTS (
       SELECT FROM pg_depend d
       WHERE d.refclassid = 'pg_namespace'::regclass AND d.refobjid = 'public'::regnamespace
         AND d.classid <> 'pg_extension'::regclass
         AND NOT EXISTS (SELECT FROM pg_depend e WHERE e.classid = d.classid AND e.objid = d.objid
                         AND e.refclassid = 'pg_extension'::regclass AND e.deptype = 'e')
     ) THEN
    RAISE EXCEPTION 'expected an empty dedicated database';
  END IF;
END
$bootstrap$;

REVOKE ALL ON DATABASE :"expected_db" FROM PUBLIC, :"app_role";
REVOKE ALL ON SCHEMA public FROM PUBLIC, :"app_role";
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
GRANT CONNECT ON DATABASE :"expected_db" TO :"app_role";
GRANT USAGE, CREATE ON SCHEMA public TO :"app_role";
COMMIT;
