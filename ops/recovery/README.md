# Standalone PostgreSQL recovery

Run from the repository root with Bun and PostgreSQL clients on PATH. The test
harness supplies a private Unix socket and disposable databases. No live URL,
download, system initdb or master key is needed.
For direct test runs, leave `PGPORT` unset or set it to `5432`. The harness
expects that socket port when it starts PostgreSQL, before the test launches
its dump and restore clients.

```sh
bun install --frozen-lockfile
pg_dump --version
pg_restore --version
PGPORT=5432 bun test platform/cli-db/test/pg-recovery.test.ts
```

Use matching dump and restore clients at least as new as the source server.
Prefer the same major version throughout. Check extension availability and
roles before restoring. Loading into an older major than the dump client
is not guaranteed. The local drill passed with both clients at 18.7 and
both databases on server 17.10. Record versions from each run.

The test captures two tasks and a secret encrypted with a random in-memory
key. It compares task and secret counts, task contents and the full migration
ledger immediately after restore and after each of two application opens.
Only the original key should decrypt the fixture. A copy truncated at the
tail still lists successfully but must fail to restore and leave no public
relations. The test removes its private directory and drops its databases
even on failure.

## Inspect a standalone restore

For manual inspection, use only a trusted synthetic archive you created on
an isolated scratch cluster. A dump can execute code. Never point this
procedure at an existing application database. The automated drill above
takes no arguments and deletes its archive. For a separate rehearsal, use
a private directory (mode 0700) containing the scratch cluster's socket
directory and fixture.dump. Run from that directory with a scratch role
named ob and a pre-created empty database named recovery_check.

```sh
set -eu
scratch=$(pwd -P)
test -S "$scratch/socket/.s.PGSQL.5432"
test -f "$scratch/fixture.dump"
scratch_pg() {
  env -i PATH="$PATH" PGHOST="$scratch/socket" PGPORT=5432 PGUSER=ob \
    PGDATABASE=recovery_check PGPASSFILE=/dev/null "$@"
}
scratch_pg psql -Xw -v ON_ERROR_STOP=1 -c '\conninfo' \
  -c "SELECT current_database(), current_user, version(), current_setting('data_directory')"
scratch_pg pg_restore --list fixture.dump
```

Stop unless socket, cluster data directory, database, role and archive
provenance match your independently recorded scratch allocation. Confirm
the source has a different name. Then in the same shell run

```sh
test "$(scratch_pg psql -XwAt -v ON_ERROR_STOP=1 -c "
  SELECT current_database() = 'recovery_check' AND current_user = 'ob'
    AND inet_server_addr() IS NULL AND NOT EXISTS (
      SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace
    )")" = t
scratch_pg pg_restore --no-password --dbname recovery_check \
  --exit-on-error --single-transaction fixture.dump
scratch_pg psql -Xw -v ON_ERROR_STOP=1 \
  -c 'SELECT count(*) FROM item' -c 'SELECT count(*) FROM secret' \
  -c 'SELECT * FROM __drizzle_migrations ORDER BY id'
```

Compare with the source manifest before opening the application. Discard
the scratch cluster and private archive after inspection. On failure start
again with a fresh empty target. Never clean or overwrite the source.

## Before a live switch

Keep the previous database intact. Save the active connection pointer
(including any environment override) and its permissions in protected
storage without printing credentials. Quiesce writers, record the final
write watermark and verify the recovered target against it. Switch only
after validation and approval. Restart clients and check their database
identity and reads before resuming writes. To revert, stop writers, reconcile
any writes accepted since switching, restore the previous pointer and
permissions, restart clients and verify identity and reads again.

## Evidence still required for rollout

- Record UTC capture time, newest recovered write and elapsed restore time.
  Compare age and downtime with recovery objectives. December 1 and 3 release
  assets are consistent with a monthly schedule starting on the first.
  Upload dates alone cannot establish freshness or recoverability.
- Verify an independent private destination, restricted read access,
  retention and pruning. Retrieve and validate a retained copy independently.
- Recover the matching key from separate escrow and verify decryption
  without logging values.
- Check hourly snapshot timestamps, gaps and an isolated snapshot restore.
- Verify base backup and continuous WAL coverage by replay to a chosen time.
- Restore the separate ToggleSlash payload and compare its manifest and
  contents. Database recovery alone covers none of these live checks.
