// A command plugin with its own API handlers, which reach the server through ctx.client and the generic
// plugin-api calls (apiRequest, apiDownload), and print through ob's own output queue.
import { apiDownload, apiRequest, definePlugin, pluginFlag, printRaw, UsageError, usageOn400 } from "../../../../src/plugin-api.ts";

/** The credential echo-secret sends; a test checks it never reaches stderr. */
export const ECHO_SECRET = "echo-secret-value-9f3c";

export default definePlugin({
  apiVersion: 1,
  name: "api-echo",
  commands: {
    "echo-api": {
      help: { summary: "Echo through the API from a command plugin", usage: ["echo-api"] },
      handler: () => {
        console.log("echo-api local");
      },
      apiHandler: async (ctx) => {
        const result = await ctx.client.slackUnread(1);
        console.log(`echo-api api ${JSON.stringify(result)}`);
      },
    },
    "echo-request": {
      help: { summary: "Call a plugin route with apiRequest", usage: ["echo-request"] },
      handler: () => {},
      apiHandler: async (ctx) => {
        const result = await apiRequest<{ id: number }>(ctx, "POST", "/echo/items?tag=x", { name: "one" });
        printRaw(`echo-request id ${result.id}\n`);
      },
    },
    "echo-download": {
      help: { summary: "Download a plugin route with apiDownload", usage: ["echo-download --dest <file>"] },
      flags: { dest: { type: "string" } },
      handler: () => {},
      apiHandler: async (ctx) => {
        const dest = pluginFlag(ctx, "dest");
        if (typeof dest !== "string") throw new UsageError("echo-download needs --dest");
        const bytes = await apiDownload(ctx, "/echo/file", dest);
        printRaw(`echo-download ${bytes} bytes\n`);
      },
    },
    "echo-silent": {
      help: { summary: "An API handler that prints nothing", usage: ["echo-silent"] },
      handler: () => {},
      apiHandler: () => {},
    },
    "echo-secret": {
      help: { summary: "Send a credential in the body and declare it for redaction", usage: ["echo-secret"] },
      handler: () => {},
      apiHandler: async (ctx) => {
        await apiRequest(ctx, "POST", "/echo/secret", { value: ECHO_SECRET }, [ECHO_SECRET]);
      },
    },
    "echo-usage": {
      help: { summary: "A 400 from a plugin route exits 2 under usageOn400", usage: ["echo-usage"] },
      handler: () => {},
      apiHandler: async (ctx) => {
        await usageOn400(apiRequest(ctx, "GET", "/echo/bad"));
      },
    },
  },
});
