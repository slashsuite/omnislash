// The slack command plugin, bundled with ob. `slack unread` reads the Slack messages ingested before the
// poll was retired (208). Turn it on by listing this file in plugins.json (apps/cli/docs/commands.md,
// "Bundled plugins").
//
// The data code (recentSlackMessages, renderSlackUnread) stays in core: the shared server serves
// /api/ob/slack/unread from it. Only the command moved here.
import { cmdSlack, renderSlackUnread } from "../../src/commands/slack.ts";
import { print } from "../../src/output.ts";
import { UsageError, definePlugin, type ApiCtx } from "../../src/plugin-api.ts";

/** `slack` on an API client: one typed call to /slack/unread, rendered as the local command renders it. */
async function apiSlack(ctx: ApiCtx): Promise<void> {
  const sub = ctx.args[0] ?? "unread";
  if (sub === "sync") {
    throw new UsageError(
      "slack sync is retired (ob 208): it needed a Slack token that never existed, and work Slack awareness now comes from the Claude Slack connector. `slack unread` still reads what was ingested.",
    );
  }
  if (sub === "unread") {
    const limit = ctx.flags.limit ? Number(ctx.flags.limit) : 20;
    if (!Number.isFinite(limit) || limit <= 0) {
      throw new UsageError("slack unread --limit must be a positive number");
    }
    const res = await ctx.client.slackUnread(limit);
    if (ctx.mode === "json") print(JSON.stringify(res.messages, null, 2));
    else if (ctx.mode === "quiet") print(res.messages.map((r) => String(r.id)).join("\n"));
    else print(renderSlackUnread(res.messages));
    return;
  }
  throw new UsageError(`unknown slack subcommand '${sub}' (unread)`);
}

export default definePlugin({
  apiVersion: 1,
  name: "slack",
  commands: {
    slack: {
      handler: cmdSlack,
      apiHandler: apiSlack,
      // No flags: `--limit` is a core string flag, shared as is.
      help: {
        summary: "Read previously ingested Slack messages (read-only)",
        usage: ["slack unread [--limit <n>]"],
        subcommands: {
          unread: {
            summary: "List ingested unread Slack messages",
            usage: ["slack unread [--limit <n>]"],
            flags: [{ flag: "--limit <n>", description: "Maximum messages to show" }],
            examples: ["slack unread --limit 20"],
          },
        },
        examples: ["slack unread"],
      },
    },
  },
});
