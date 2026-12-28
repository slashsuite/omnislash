#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
export LC_ALL=C
fail() { echo "clone: $1" >&2; exit 1; }
(( $# == 0 )) || fail "no arguments accepted"
source_db=${OBPG_DB-}
target=${OBPG_DEV_DB-}
role=${OBPG_GRANT_ROLE-}
incoming=${target}_incoming
old=${target}_old
identifier() {
  [[ $1 =~ ^[a-z][a-z0-9_]{0,62}$ ]] || fail "invalid identifier"
  case $1 in postgres|public|template*|pg_*) fail "reserved identifier";; esac
}
ordinary() {
  identifier "$1"
  case $1 in *_incoming|*_old|*_restore_check) fail "scratch identifier";; esac
}
ordinary "$source_db"
ordinary "$target"
identifier "$incoming"
identifier "$old"
[[ $source_db != "$target" ]] || fail "source and target coincide"
if [[ -v OBPG_GRANT_ROLE ]]; then
  ordinary "$role"
  [[ $role != "$source_db" && $role != "$target" ]] || fail "role and database coincide"
fi

policy=$HOME/.config/ob/clone.allow
[[ -f $policy && ! -L $policy && -O $policy && $(stat -c %a "$policy") == 600 ]] ||
  fail "need private clone.allow"
grep -Fxq "$source_db $target" "$policy" || fail "pair not approved"
exec 9>"$policy.$target.lock"
flock -n 9 || fail "clone already running"

# libpq accepts host lists and service files. Pass only one local socket.
socket=${PGHOST-/var/run/postgresql}
port=${PGPORT-5432}
[[ $socket == /* && $socket != *,* && $port =~ ^[0-9]+$ ]] || fail "need local socket"
pg=(env -i PATH="$PATH" PGHOST="$socket" PGPORT="$port" PGUSER="${PGUSER-$(id -un)}"
    PGPASSFILE=/dev/null PGOPTIONS='-c search_path=pg_catalog')
sql() { "${pg[@]}" psql -XqAtw -v ON_ERROR_STOP=1 -d "$1" -c "$2" 2>/dev/null; }
admin() { sql postgres "$1"; }
check_role() {
  [[ -n $role ]] || return 0
  [[ $(admin "SELECT rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole
    OR rolreplication OR rolbypassrls OR oid=(SELECT datdba FROM pg_database WHERE datname='$source_db')
    OR has_database_privilege(oid,'$source_db','CONNECT'))
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid OR roleid=r.oid)
    FROM pg_roles r WHERE rolname='$role'") == t ]] || fail "unsafe grant role"
}
check_role
[[ $(admin "SELECT count(*) FROM pg_database WHERE datname IN ('$source_db','$target') AND datistemplate") == 0 ]] ||
  fail "template database"
previous=$(admin "SELECT oid FROM pg_database WHERE datname='$target'")
[[ $(admin "SELECT count(*) FROM pg_database WHERE datname IN ('$incoming','$old')") == 0 ]] ||
  fail "scratch or rollback database exists"

work=$(mktemp -d /tmp/ob-clone.XXXXXXXX)
created=
cleanup() {
  rm -rf -- "$work"
  if [[ -n $created && $(admin "SELECT oid FROM pg_database WHERE datname='$incoming'") == "$created" ]]; then
    admin "DROP DATABASE \"$incoming\"" || echo "clone: inspect scratch manually" >&2
  fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
# Never forward diagnostics that could contain COPY data.
phase=capture
trap 'fail "$phase failed"' ERR
counts() {
  "${pg[@]}" psql -XqAtw -v ON_ERROR_STOP=1 -d "$1" 2>/dev/null <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT format('SELECT %L, count(*) FROM public.%I',
              encode(convert_to(relname,'UTF8'),'hex'), relname)
FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p')
ORDER BY relname COLLATE "C"
\gexec
COMMIT;
SQL
}
counts "$source_db" > "$work/before"
"${pg[@]}" PGOPTIONS='-c default_transaction_read_only=on' pg_dump -w -Fc -f "$work/archive" "$source_db" 2>/dev/null
phase=restore
admin "CREATE DATABASE \"$incoming\" TEMPLATE template0 ALLOW_CONNECTIONS false"
created=$(admin "SELECT oid FROM pg_database WHERE datname='$incoming'")
admin "REVOKE ALL ON DATABASE \"$incoming\" FROM PUBLIC;
       ALTER DATABASE \"$incoming\" ALLOW_CONNECTIONS true"
"${pg[@]}" pg_restore -w --exit-on-error --no-owner --no-acl -d "$incoming" "$work/archive" >/dev/null 2>&1

phase=verification
counts "$incoming" > "$work/copy"
cmp -s "$work/before" "$work/copy"
sql "$incoming" 'BEGIN; CREATE TABLE public.ob_clone_canary (n int);
  INSERT INTO public.ob_clone_canary VALUES (1); ROLLBACK;'
[[ $(sql "$source_db" "SELECT to_regclass('public.ob_clone_canary') IS NULL") == t ]] ||
  fail "source canary exists"
counts "$source_db" > "$work/after"
cmp -s "$work/after" "$work/copy"

phase=permissions
check_role
grant=
if [[ -n $role ]]; then
  sql "$incoming" "GRANT USAGE ON SCHEMA public TO \"$role\";
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO \"$role\";
    GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO \"$role\""
  grant="GRANT CONNECT ON DATABASE \"$target\" TO \"$role\";"
fi
phase=swap
retain=
if [[ -n $previous ]]; then
  retain="ALTER DATABASE \"$target\" ALLOW_CONNECTIONS false;
          ALTER DATABASE \"$target\" RENAME TO \"$old\";"
fi
admin "BEGIN;
  $retain
  ALTER DATABASE \"$incoming\" RENAME TO \"$target\";
  $grant
  COMMIT;"
created=
echo "clone: verified and installed $target"
