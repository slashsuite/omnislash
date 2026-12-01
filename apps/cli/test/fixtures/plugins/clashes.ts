// OS-290 fixture: every command here but `wave` is refused (core name, taken name, bad flags).
import { definePlugin } from "../../../src/plugin-api.ts";

export default definePlugin({
  apiVersion: 1,
  name: "clashes",
  commands: {
    list: { help: { summary: "Shadow the core list", usage: ["list"] }, handler: () => console.log("plugin list ran") },
    greet: { help: { summary: "A second greet", usage: ["greet"] }, handler: () => console.log("second greet ran") },
    "json-clash": {
      help: { summary: "Retypes --json", usage: ["json-clash"] },
      flags: { json: { type: "string" } },
      handler: () => console.log("json-clash ran"),
    },
    "letter-clash": {
      help: { summary: "Takes -q for another flag", usage: ["letter-clash"] },
      flags: { quick: { type: "boolean", short: "q" } },
      handler: () => console.log("letter-clash ran"),
    },
    wave: { help: { summary: "Wave from the clashes plugin", usage: ["wave"] }, handler: () => console.log("waved") },
  },
});
