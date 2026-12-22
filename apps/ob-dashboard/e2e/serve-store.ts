import { fileURLToPath } from "node:url";
import { createSidecar } from "../../cli/src/realtime.ts";
import { provideStore } from "../provided-store.ts";
import { createObHandler } from "../serve-handler.ts";
import type { Store } from "../../cli/src/db/store.ts";

export async function serveStore(store: Store, port: number, domain: string) {
  provideStore(async () => store);

  const ssr = (await import(fileURLToPath(new URL("../dist/server/server.js", import.meta.url)))).default as {
    fetch: (req: Request) => Response | Promise<Response>;
  };
  const sidecar = createSidecar({ store: async () => store, pollMs: 500 });
  try {
    const handler = createObHandler({
      clientDir: fileURLToPath(new URL("../dist/client", import.meta.url)),
      ssr,
      sidecar,
      swSource: null,
      jasperAuth: {
        domain: async () => domain,
        async load() { throw new Error("Unexpected OAuth"); },
        async fetch() { throw new Error("Unexpected network request"); },
      },
    });

    const server = Bun.serve({ port, hostname: "127.0.0.1", idleTimeout: 255, websocket: handler.websocket, fetch: handler.fetch });
    return {
      url: server.url.origin,
      async stop() {
        sidecar.stop();
        await server.stop(true);
      },
    };
  } catch (error) {
    sidecar.stop();
    throw error;
  }
}
