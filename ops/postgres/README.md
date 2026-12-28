# Prepare a dedicated PostgreSQL database

An operator creates a new database from template0 and a separate, ordinary
LOGIN role with no members, memberships or administrative attributes. Keep the database
and public schema under admin control. Set site network and authentication
rules separately. Keep other clients out until setup finishes. The server
must provide unaccent and pg_trgm.

From the checkout root, start a fresh psql session on the operator machine
with the intended database admin connection. Check the server and database
with `\conninfo`. Supply the expected name independently of the connection
and the existing login name. For example, in that session run

```psql
\set expected_db omnislash
\set app_role omnislash_app
\i ops/postgres/bootstrap.sql
```

Use `psql -X` and no surrounding transaction. For unattended use, pass both
names with `-v` and the script with `-f`. Stop on any error and disconnect
to roll back an aborted transaction. No admin credential goes to the app host.

The script removes PUBLIC database and public schema privileges, installs
both extensions as admin and grants the login CONNECT and public schema
USAGE and CREATE. It refuses protected databases, other explicit grantees
and unrelated schemas or objects. Repeat with the same inputs only before
migration. Once migrations create objects the database is populated and
bootstrap deliberately refuses it. Use the normal deploy migration path for
subsequent upgrades. The same login runs migrations and the application,
owns the migrated objects and creates the ob_search text search configuration.

Supply the restricted connection URL through `OMNISLASH_PG_URL_FILE` and
the independent master key through `OMNISLASH_MASTER_KEY_FILE`. Provision
both privately outside SQL and version control. Retain backups and their
matching keys. Keep the previous database and pointer available until verified.
On failure stop writers, switch the URL file back to the previous database
with its matching key and verify reads before resuming writes. Reconcile any
writes since cutover first. Discard only a confirmed disposable scratch
database. Never clear a populated target to make bootstrap pass.
