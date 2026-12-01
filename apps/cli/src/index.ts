#!/usr/bin/env bun
import { run } from "./cli.ts";
import { flushStdout } from "./output.ts";
import { migrateOmnibusHomeOnStartup, migrateStandaloneConfigOnStartup } from "./home-migrate.ts";

// A machine moved from omnibus: copy its T3 credential and Google OAuth state into ~/.omnislash once (OS-215).
migrateOmnibusHomeOnStartup();
// And write its API base and private repos dir into its own files, so it runs with no omnibus env.
migrateStandaloneConfigOnStartup();
const code = await run(process.argv.slice(2));
// `process.exit` does not wait for a pipe to drain, so a large printRaw (`ob secret get`) was cut at the
// pipe buffer (131072 bytes) while the exit code still said 0 (OB-1829). Wait for the write, then exit.
await flushStdout();
process.exit(code);
