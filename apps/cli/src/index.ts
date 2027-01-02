#!/usr/bin/env bun
import { run } from "./cli.ts";
import { flushStdout } from "./output.ts";
import { migrateOmnibusHomeOnStartup } from "./home-migrate.ts";


migrateOmnibusHomeOnStartup();
const code = await run(process.argv.slice(2));


await flushStdout();
process.exit(code);
