// The whatsapp command plugin, bundled with ob. Turn it on by listing this file in plugins.json
// (apps/cli/docs/commands.md, "Bundled plugins").
//
// The bridge, ingest and send code (platform/cli-whatsapp), the server routes, the host jobs and the daemon
// jobs stay in core. Only the command moved here.
import { readFileSync } from "node:fs";
import { cmdWhatsapp, confirmWhatsappSend, renderHits } from "../../../../platform/cli-whatsapp/src/commands/whatsapp.ts";
import { describeAttachment, MAYBE_ALREADY_GONE_TAIL, partialSendMessage } from "../../../../platform/cli-whatsapp/src/whatsapp/send.ts";
import { ApiError } from "../../src/api/client.ts";
import { WHATSAPP_PREF_ACTIONS, type WhatsappPrefAction } from "../../src/api/contract.ts";
import { apiWhatsappBridgeStatus, apiWhatsappSync } from "../../src/api/host-job-client.ts";
import { print } from "../../src/output.ts";
import { AppError, UsageError, definePlugin, type ApiCtx } from "../../src/plugin-api.ts";

/**
 * `ob whatsapp` (366, OB-1809): the bridge is on the API host, so all of it is served but `bridge run|start|stop`.
 * sync and bridge status are host jobs, the rest are routes. send's human gate runs here, on the caller's terminal.
 */
async function apiWhatsapp(ctx: ApiCtx): Promise<void> {
  const sub = ctx.args[0] ?? "sync";

  if (sub === "search") {
    const query = ctx.args.slice(1).join(" ");
    if (!query) throw new UsageError("whatsapp search requires a <query>");
    const limit = ctx.flags.limit ? Number(ctx.flags.limit) : undefined;
    const res = await ctx.client.whatsappSearch(query, limit);
    if (ctx.mode === "json") print(JSON.stringify(res.hits, null, 2));
    else print(renderHits(res.hits));
    return;
  }

  if (sub === "recent") {
    const limit = ctx.flags.limit ? Number(ctx.flags.limit) : undefined;
    if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) {
      throw new UsageError("whatsapp recent --limit must be a positive number");
    }
    const res = await ctx.client.whatsappRecent({ since: typeof ctx.flags.since === "string" ? ctx.flags.since : undefined, limit });
    if (ctx.mode === "json") print(JSON.stringify(res.hits, null, 2));
    else if (ctx.mode === "quiet") print(res.hits.map((h) => h.id).join("\n"));
    else print(res.hits.length === 0 ? "no whatsapp messages" : renderHits(res.hits));
    return;
  }

  if (sub === "sync") return apiWhatsappSync(ctx);
  if (sub === "send") return apiWhatsappSend(ctx);

  if (sub === "bio") {
    const text = ctx.args.slice(1).join(" ").trim();
    // The bio is one config key.
    const clear = ctx.flags.clear === true;
    if (clear || text) await ctx.client.configSet({ key: "self_bio", value: clear ? null : text });
    const self_bio = clear ? "" : text || ((await ctx.client.config("self_bio")).config[0]?.value ?? "");
    if (ctx.mode === "json") print(JSON.stringify({ self_bio }, null, 2));
    else if (clear) print("self-bio cleared");
    else if (text) print(`self-bio set:\n${self_bio}`);
    else print(self_bio || "(no self-bio set \u2014 `ob whatsapp bio \"<about you>\"` to set one)");
    return;
  }

  if ((WHATSAPP_PREF_ACTIONS as readonly string[]).includes(sub)) {
    const jid = ctx.args[1];
    // The two bare forms that list, as they do locally.
    if (!jid && (sub === "show" || sub === "favorite")) {
      const { chats } = await ctx.client.whatsappPrefChats(sub === "show" ? "hidden" : "favorites");
      if (ctx.mode === "json") print(JSON.stringify(chats, null, 2));
      else print(chats.length > 0 ? chats.join("\n") : sub === "show" ? "no hidden chats" : "no favourite chats");
      return;
    }
    if (!jid) throw new UsageError(`whatsapp ${sub} requires a <chat_jid>`);
    const pref = await ctx.client.whatsappPref({ chat_jid: jid, action: sub as WhatsappPrefAction });
    if (ctx.mode === "json") print(JSON.stringify(pref, null, 2));
    else {
      print(
        `${jid} \u2014 ${pref.hidden ? "hidden" : "visible"}, AI ${pref.ai_disabled ? "off" : "on"}, ${pref.favorite ? "favourite" : "not favourite"}`,
      );
    }
    return;
  }

  if (sub === "bridge") {
    if ((ctx.args[1] ?? "status") === "status") return apiWhatsappBridgeStatus(ctx);
    throw new UsageError(
      `'ob whatsapp bridge ${ctx.args[1]}' is refused: the bridge is the server's own long-running process (the omnislash-whatsapp-bridge unit), and no caller needs to run it. 'ob whatsapp bridge status' reads its health, and everything else in 'ob whatsapp' reaches it through the ob API.`,
    );
  }

  throw new UsageError(
    `unknown subcommand 'ob whatsapp ${sub}' (sync|search|recent|send|bridge|bio|hide|show|ai-off|ai-on|favorite|unfavorite)`,
  );
}

/** Leaves room in the server's 16 MB body cap once base64 has grown the file by a third. */
const WHATSAPP_SEND_MAX_FILE_BYTES = 11_900_000;

/** No answer, or a server that gave up: the bridge may still have delivered it. */
function sendOutcomeUnknown(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 0 || e.status >= 500);
}

/**
 * OB-1809: `ob whatsapp send` over the API. The gate is the same function the local command runs, on this
 * terminal, before any request exists; only a yes puts confirm:true in a body. Every attachment is checked
 * first, so a bad one refuses before the human is asked. Nothing here retries: a timed-out send may have gone.
 */
async function apiWhatsappSend(ctx: ApiCtx): Promise<void> {
  const to = ctx.flags.to;
  const body = ctx.flags.body;
  if (!to) throw new UsageError("whatsapp send requires --to <jid>");
  const files = (ctx.flags.file ?? []).map(describeAttachment);
  if (!body && files.length === 0) throw new UsageError("whatsapp send requires --body <text> (or --file <path>)");
  for (const f of files) {
    if (f.size > WHATSAPP_SEND_MAX_FILE_BYTES) {
      throw new AppError(`cannot send ${f.name} over the ob API: ${f.size} bytes is over the ${WHATSAPP_SEND_MAX_FILE_BYTES} byte limit`);
    }
  }

  if (!(await confirmWhatsappSend(ctx.flags, to, body, files))) return;
  const resend = ctx.flags.resend === true ? { resend: true } : {};

  if (files.length === 0) {
    try {
      const res = await ctx.client.whatsappSend({ to, body: body ?? "", confirm: true, ...resend });
      if (ctx.mode === "json") print(JSON.stringify(res, null, 2));
      else print(`sent to ${res.to}`);
    } catch (e) {
      if (!sendOutcomeUnknown(e)) throw e;
      throw new AppError(`${(e as Error).message}. The message may have gone: check ob whatsapp recent before sending it again.`);
    }
    return;
  }
  // One message per file, in order, the caption on the first, as locally. A failure stops the rest and says how far it got.
  const results = [];
  for (const [i, f] of files.entries()) {
    try {
      const file = { name: f.name, data_base64: readFileSync(f.path).toString("base64") };
      results.push(await ctx.client.whatsappSend({ to, body: i === 0 ? (body ?? "") : "", confirm: true, file, ...resend }));
    } catch (e) {
      // OB-1909: the host's "an identical send may already have gone" refusal is shown as it is (after a file went, with what went).
      const maybeGone = e instanceof ApiError && e.status === 409 && e.message.includes(MAYBE_ALREADY_GONE_TAIL);
      if (maybeGone && results.length === 0) throw e;
      const message = partialSendMessage({
        to,
        body,
        files: ctx.flags.file ?? [],
        sent: results.length,
        failedUnknown: maybeGone || sendOutcomeUnknown(e),
      });
      throw new AppError(`${(e as Error).message}\n${message}`);
    }
  }
  if (ctx.mode === "json") print(JSON.stringify(results, null, 2));
  else print(`sent ${results.length} file${results.length === 1 ? "" : "s"} to ${to}`);
}

export default definePlugin({
  apiVersion: 1,
  name: "whatsapp",
  commands: {
    whatsapp: {
      handler: cmdWhatsapp,
      apiHandler: apiWhatsapp,
      // No flags: every whatsapp flag (--to, --body, --file, --yes, --resend, --limit, --since, --clear, --backfill, --days, --max) is a core flag, shared as is.
      help: {
        summary: "Sync, search, send, and configure WhatsApp chats and bridge",
        usage: ["whatsapp <subcommand> [args]"],
        subcommands: {
          sync: {
            summary: "Ingest messages and receipts from the WhatsApp bridge",
            usage: ["whatsapp sync [--backfill] [--since <when>|--days <n>] [--max <n>]"],
            flags: [
              { flag: "--backfill", description: "Backfill older bridge history" },
              { flag: "--since <when>", description: "Start timestamp or date" },
              { flag: "--days <n>", description: "Number of days to backfill" },
              { flag: "--max <n>", description: "Max messages per run (default 2000)" },
            ],
            examples: ["whatsapp sync"],
          },
          search: {
            summary: "Full-text search over ingested WhatsApp messages",
            usage: ["whatsapp search <query>"],
            examples: ['whatsapp search "flight"'],
          },
          recent: {
            summary: "List most-recent ingested WhatsApp messages",
            usage: ["whatsapp recent [--limit <n>] [--since <when>]"],
            flags: [
              { flag: "--limit <n>", description: "Maximum messages to print" },
              { flag: "--since <when>", description: "Only messages since date or duration" },
            ],
            examples: ["whatsapp recent --limit 20"],
          },
          send: {
            summary: "Send a WhatsApp message or PDF/image attachment with confirmation",
            usage: ["whatsapp send --to <jid> (--body <text> | --file <path>...) [--yes] [--resend]"],
            flags: [
              { flag: "--to <jid>", description: "Recipient JID (required)" },
              { flag: "--body <text>", description: "Message text (or caption for first file)" },
              { flag: "--file <path>", description: "Attach PDF, jpg, or png (repeatable, <=11.9 MB each)" },
              { flag: "-y, --yes", description: "Skip interactive y/N confirmation prompt" },
              { flag: "--resend", description: "Send past a 24h unknown-outcome duplicate guard" },
            ],
            examples: ['whatsapp send --to 27820001111@s.whatsapp.net --body "On my way"'],
            notes: ["Confirmation always runs on this terminal before any send request is made."],
          },
          bridge: {
            summary: "Manage the local Go WhatsApp bridge lifecycle or check status",
            usage: ["whatsapp bridge run | start | stop | status"],
            examples: ["whatsapp bridge status"],
            notes: ["Over the API only 'status' is served; run/start/stop belong to the server host."],
          },
          bio: {
            summary: "Show, set, or clear the global self-bio for suggested replies",
            usage: ["whatsapp bio [<text>]", "whatsapp bio --clear"],
            flags: [{ flag: "--clear", description: "Remove the stored self-bio" }],
            examples: ['whatsapp bio "Short and direct"'],
          },
          hide: {
            summary: "Hide a chat JID from the dashboard feed",
            usage: ["whatsapp hide <chat_jid>"],
            examples: ["whatsapp hide 12345@g.us"],
          },
          show: {
            summary: "Un-hide a chat JID or list currently hidden chats",
            usage: ["whatsapp show [<chat_jid>]"],
            examples: ["whatsapp show", "whatsapp show 12345@g.us"],
          },
          "ai-off": {
            summary: "Disable AI-suggested replies for a chat",
            usage: ["whatsapp ai-off <chat_jid>"],
            examples: ["whatsapp ai-off 12345@g.us"],
          },
          "ai-on": {
            summary: "Re-enable AI-suggested replies for a chat",
            usage: ["whatsapp ai-on <chat_jid>"],
            examples: ["whatsapp ai-on 12345@g.us"],
          },
          favorite: {
            summary: "Favorite a chat JID or list favorited chats",
            usage: ["whatsapp favorite [<chat_jid>]"],
            examples: ["whatsapp favorite"],
          },
          unfavorite: {
            summary: "Remove favorite status from a chat JID",
            usage: ["whatsapp unfavorite <chat_jid>"],
            examples: ["whatsapp unfavorite 12345@g.us"],
          },
        },
        examples: ["whatsapp recent --limit 10", "whatsapp bridge status"],
        notes: ["Served over the API: search/recent/send/prefs/status talk to the API host; send confirms here."],
      },
    },
  },
});
