



import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getStore } from "../cli/src/db/store.ts";
import { createSidecar } from "../cli/src/realtime.ts";
import { settingFor } from "../cli/src/settings.ts";
import { defaultMasterKey, getSecret } from "../cli/src/secrets.ts";
import { startSentry } from "../cli/src/sentry/report.ts";
import { stampedServiceWorker } from "../../platform/dashboard-kit/src/server/sw-version.ts";
import { bootBind } from "./boot-bind.ts";
import { provideStore } from "./provided-store.ts";
import { createObHandler } from "./serve-handler.ts";

const CLIENT_DIR = fileURLToPath(new URL("./dist/client", import.meta.url));
const ssr = (await import(new URL("./dist/server/server.js", import.meta.url).href)).default as {
  fetch: (req: Request) => Response | Promise<Response>;
};
const swSource = existsSync(join(CLIENT_DIR, "sw.js")) ? stampedServiceWorker(CLIENT_DIR) : null;


const PORT = Number(process.env.PORT);
if (!Number.isInteger(PORT) || PORT <= 0) throw new Error("ob-dashboard: set PORT");

const ASKED_HOST = process.env.HOST?.trim() || "127.0.0.1";
const TLS_CERT = process.env.OMNISLASH_WEB_TLS_CERT?.trim() || "";
const TLS_KEY = process.env.OMNISLASH_WEB_TLS_KEY?.trim() || "";
const tls = TLS_CERT && TLS_KEY ? { cert: readFileSync(TLS_CERT, "utf8"), key: readFileSync(TLS_KEY, "utf8") } : null;


const store = () => getStore({ migrate: false });

provideStore(store);



const HOST = await bootBind({ asked: ASKED_HOST, readTeamServer: async () => settingFor(await store(), "team_server") });



await startSentry("web", store);

const handler = createObHandler({
  jasperAuth: {
    fetch,
    domain: async () => (await settingFor(await store(), "jasper_signin_domain")).trim(),
    async load(domain) {
      const db = await store();
      const issuer = await settingFor(db, "jasper_oidc_issuer");
      const key = defaultMasterKey().get();
      const [clientId, clientSecret, secret] = await Promise.all(
        ["jasper-google-client-id", "jasper-google-client-secret", "jasper-session-secret"].map(name => getSecret(db, name, key)),
      );
      if (!issuer || !clientId || !clientSecret || !secret) throw new Error("Incomplete sign-in configuration");
      return { domain, issuer, clientId, clientSecret, secret };
    },
  },
  clientDir: CLIENT_DIR,
  ssr,
  sidecar: createSidecar({ store }),
  swSource,
});

Bun.serve({
  port: PORT,
  hostname: HOST,
  ...(tls ? { tls } : {}),

  idleTimeout: 255,
  websocket: handler.websocket,
  fetch: handler.fetch,
});

console.log(`ob-dashboard (built): ${tls ? "https" : "http"}://${HOST}:${PORT}`);
