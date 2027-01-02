#!/usr/bin/env bun








import { runSweep } from "../apps/cli/src/api/route-sweep.ts";

process.exit(await runSweep(Bun.argv.slice(2)));
