// OS-290 fixture: a working command plugin. Its command reads its own flags and the ctx, and maps errors.
import { AppError, UsageError, definePlugin, pluginFlag } from "../../../src/plugin-api.ts";

export default definePlugin({
  apiVersion: 1,
  name: "hello",
  commands: {
    greet: {
      help: {
        summary: "Greet someone from a command plugin",
        usage: ["greet <who> [--greeting <word>] [--boom|--misuse] [--touch-db]"],
        flags: [{ flag: "--greeting <word>", description: "The word to greet with" }],
        examples: ["greet world --greeting hi"],
      },
      flags: {
        greeting: { type: "string", short: "g" },
        boom: { type: "boolean" },
        misuse: { type: "boolean" },
        "touch-db": { type: "boolean" },
        // The same name, type and letter as the core flag: shared, no warning.
        quiet: { type: "boolean", short: "q" },
      },
      handler: (ctx) => {
        if (pluginFlag(ctx, "boom")) throw new AppError("greet went boom");
        if (pluginFlag(ctx, "misuse")) throw new UsageError("greet needs someone to greet");
        if (pluginFlag(ctx, "touch-db")) {
          const row = ctx.db.query("SELECT 1 AS one").get() as { one: number };
          console.log(`db:${row.one}`);
        }
        const greeting = pluginFlag(ctx, "greeting") ?? "hello";
        console.log(`${String(greeting)}, ${ctx.args.join(" ") || "nobody"} (mode ${ctx.mode})`);
      },
    },
  },
});
