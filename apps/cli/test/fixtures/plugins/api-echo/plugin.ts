// A command plugin with its own API handler, which reaches the server through ctx.client.
import { definePlugin } from "../../../../src/plugin-api.ts";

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
  },
});
