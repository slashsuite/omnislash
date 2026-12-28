# Refresh a disposable PostgreSQL copy

Rehearse on an isolated cluster with synthetic data before production use. A copy contains sensitive source data. Use only a trusted source, including its schema, functions and extensions. Restoring a dump can run source-controlled code as the database administrator. Restrict installation and container access to trusted operators.

## Database container

Use Linux with Bash, GNU coreutils, grep, cmp, util-linux flock and matching PostgreSQL client tools. The postgres login needs a private home, local peer authentication as the cluster administrator, access to the postgres maintenance database and enough space for the archive in /tmp and both copies. The socket defaults to /var/run/postgresql on port 5432. Set PGHOST to one absolute socket directory and PGPORT in the postgres login environment if needed. Keep PATH trusted.

As the postgres OS user create ~/.config/ob with mode 0700. Create a regular file there named clone.allow owned by that user with mode 0600. Keep it outside all checkouts. Enter one exact source and disposable target per line with a single space, for example

```text
example_source example_copy
```

Never approve a source or shared database as a target. Keep the client protect list too. Leave the empty per-target lock files in place. Avoid other database administration and role changes during a run. Use lowercase ASCII names beginning with a letter, followed by letters, digits or underscores. Use distinct names up to 63 bytes (54 for the target). Avoid postgres, public, template*, pg_* and endings _incoming, _old and _restore_check.

## Client

Copy [the profile](db-clone.example.json) and [the executable](clone.sh) together into a private configuration directory. Set OB_DB_CLONE_FILE to the absolute JSON path or use ~/.config/ob/db-clone.json under the default XDG configuration. Relative script paths follow the real profile. Replace the sample container, SSH destination, database names and protections. Keep installPath in a root-controlled directory. Store no credentials in either file or the allowlist.

Run `ob db clone --dry-run` to inspect the commands offline. After rehearsal, `ob db clone` installs the executable when needed and calls it as postgres with OBPG_DB and OBPG_DEV_DB. Omit OBPG_GRANT_ROLE with `--no-grant` or select an existing dedicated login with `--grant-role`. It must have no role memberships in either direction, administrative attributes, source ownership or source CONNECT, including via PUBLIC. The helper never adjusts source privileges. Only the copy receives CONNECT and public schema usage, table reads and writes and sequence privileges. PUBLIC has no database access.

## Verification and rollback

The read-only custom dump is a point-in-time copy. The helper compares public table names and counts before capture, on the restored copy and again on the source. Same-count updates and changes between observations can escape detection. Reserve public.ob_clone_canary for the rolled-back write check. The helper discards source ownership and ACLs. It refuses existing scratch names and never disconnects users. Let sessions drain before refreshing.

A refresh atomically renames the previous copy to example_copy_old and disables its connections. From the postgres maintenance database, after draining the current copy, **only for rollback**, substitute your names and run with psql ON_ERROR_STOP enabled

```sql
BEGIN;
ALTER DATABASE example_copy ALLOW_CONNECTIONS false;
ALTER DATABASE example_copy RENAME TO example_copy_incoming;
ALTER DATABASE example_copy_old RENAME TO example_copy;
ALTER DATABASE example_copy ALLOW_CONNECTIONS true;
COMMIT;
```

Verify the restored copy before dropping the displaced database with `DROP DATABASE example_copy_incoming`. After an accepted refresh, retire the disabled rollback copy with `DROP DATABASE example_copy_old` before the next refresh. Inspect any leftover scratch database or private /tmp/ob-clone.* directory after interruption and confirm ownership and provenance before manual cleanup.
