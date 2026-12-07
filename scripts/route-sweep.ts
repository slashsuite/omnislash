#!/usr/bin/env bun
// Usage: bun scripts/route-sweep.ts <base-url>
//
// Asks a running API server for every GET route the client can call (GET only, so nothing is written) and
// prints each route it does not serve (a gap), refuses with a 401 or 403 (refused) or fails to answer (a fault),
// then a count line. Exit 0 when every route is served, 1 on any gap, refusal or fault, 2 on a usage error.
// The token comes from the same place `ob` reads it (OMNISLASH_API_TOKEN or ~/.ob_api_token) and is never printed.
// See apps/cli/src/api/route-sweep.ts.

import { runSweep } from "../apps/cli/src/api/route-sweep.ts";

process.exit(await runSweep(Bun.argv.slice(2)));
