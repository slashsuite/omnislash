// OS-290 fixture: records that it was imported, so a test can prove a core command imports no plugin.
import { definePlugin } from "../../../src/plugin-api.ts";

(globalThis as Record<string, unknown>).__obCommandPluginImported = true;

export default definePlugin({
  apiVersion: 1,
  name: "side-effect",
  commands: { "side-effect": { help: { summary: "Proves an import", usage: ["side-effect"] }, handler: () => console.log("side") } },
});
