

import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setConfig } from "../../cli/src/config.ts";
import { createSigninSession } from "../../cli/src/jasper-signin.ts";
import { openDb } from "../../cli/src/db.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { serveStore } from "./serve-store.ts";
import { seed } from "./seed.ts";
import { cliEnv, DB_PATH, E2E_DIR, MODELS_FILE, MODELS_FILE_TEXT, PORT } from "./world.ts";



Object.assign(process.env, cliEnv());
delete process.env.OMNISLASH_API;

rmSync(E2E_DIR, { recursive: true, force: true });
mkdirSync(dirname(MODELS_FILE), { recursive: true });
writeFileSync(process.env.OMNISLASH_MASTER_KEY_FILE!, randomBytes(32).toString("base64"), { mode: 0o600 });
writeFileSync(MODELS_FILE, MODELS_FILE_TEXT);

const store = sqliteStoreFor(openDb(DB_PATH, { create: true }));
await seed(store);
const domain = "example.test";
await setConfig(store, "jasper_signin_domain", domain);
await createSigninSession(store, {
  google_sub: "requester", email: "staff@example.test", name: "Staff", hd: domain,
}, "intake-token");
await createSigninSession(store, {
  google_sub: "colleague", email: "colleague@example.test", name: "Colleague", hd: domain,
}, "colleague-token");
await createSigninSession(store, {
  google_sub: "visitor", email: "visitor@outside.test", name: "Visitor", hd: domain,
}, "visitor-token");
const { url } = await serveStore(store, PORT, domain, { workspaceCounters: true });
console.log(`ob-dashboard e2e: ${url} on ${DB_PATH}`);
