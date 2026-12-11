// The google command plugin, bundled with ob: gmail, cal, agenda and google. Turn it on by listing this
// file in plugins.json (apps/cli/docs/commands.md, "Bundled plugins").
//
// The local halves (platform/cli-sources), the server routes, the credentials code and the daemon jobs
// stay in core. Only the commands moved here. The gmail-sync and cal-sync daemon jobs run `ob gmail sync`
// and `ob cal sync`, so the machine that runs them must list this plugin.
import { cmdAgenda, cmdCal, renderAgenda } from "../../../../platform/cli-sources/src/commands/calendar.ts";
import {
  cmdGmail,
  confirmedSendHash,
  draftEditFromFlags,
  draftIdArg,
  draftRequestFromFlags,
  GMAIL_SUBS,
  messageIdArg,
  printSyncResult,
  refuseUnconfirmed,
  refuseUnconfirmedDelete,
  renderCreatedDraft,
  renderDeleted,
  renderDraftList,
  renderEditedDraft,
  renderHits as renderEmailHits,
  renderRead,
  renderSent,
  saveFetchedAttachments,
  sendDraftId,
} from "../../../../platform/cli-sources/src/commands/gmail.ts";
import {
  API_CLIENT_CREDS_USAGE,
  clientCredsFromStoredGoogleJson,
  cmdGoogle,
  resolveClientCredsFromFlags,
  runGoogleAuth,
  type ClientCreds,
} from "../../../../platform/cli-sources/src/commands/google.ts";
import { mergeGoogleToken, previousGoogleToken, type GoogleToken } from "../../../../platform/cli-sources/src/google.ts";
import { assertAccountName, googleSecretName, PERSONAL_ACCOUNT } from "../../../../platform/cli-sources/src/google-accounts.ts";
import { googleAuthStored } from "../../../../platform/cli-sources/src/commands/google.ts";
import { ApiError, usageOn400 } from "../../src/api/client.ts";
import type { Flags } from "../../src/ctx.ts";
import { print } from "../../src/output.ts";
import { UsageError, definePlugin, type ApiCtx } from "../../src/plugin-api.ts";

function syncNumber(flags: Flags, key: "days" | "max"): number | undefined {
  const raw = flags[key];
  if (raw == null) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * `ob gmail` (415): search/list are store reads; sync runs on the API HOST using secret `google`.
 * 1757: draft creates a Gmail DRAFT on the host; send-draft sends an existing one only with --confirm --hash (OB-1910)
 * (without it, it shows the draft and refuses). An unknown sub refuses by name and does not call the API.
 */
/** `--account` as given, shape-checked here; the host checks it names a signed-in account (400, exit 2). */
function accountFlag(flags: Flags): string | undefined {
  return typeof flags.account === "string" ? assertAccountName(flags.account) : undefined;
}

/** Drafts and sends never pick an account: refuse before any API call when `--account` is missing. */
function draftAccount(flags: Flags, sub: string): string {
  const account = accountFlag(flags);
  if (!account) throw new UsageError(`gmail ${sub} requires --account <name> (it never picks an account for you)`);
  return account;
}

async function apiGmail(ctx: ApiCtx): Promise<void> {
  const sub = ctx.args[0];

  if (sub === "search") {
    const query = ctx.args.slice(1).join(" ");
    if (!query) throw new UsageError("gmail search requires a <query>");
    const limit = ctx.flags.limit ? Number(ctx.flags.limit) : undefined;
    const res = await usageOn400(ctx.client.gmailSearch(query, limit, accountFlag(ctx.flags)));
    if (ctx.mode === "json") print(JSON.stringify(res.hits, null, 2));
    else print(renderEmailHits(res.hits));
    return;
  }

  if (sub === "list") {
    const res = await usageOn400(
      ctx.client.gmailList({
        since: typeof ctx.flags.since === "string" ? ctx.flags.since : undefined,
        limit: ctx.flags.limit ? Number(ctx.flags.limit) : undefined,
        account: accountFlag(ctx.flags),
      }),
    );
    if (ctx.mode === "json") print(JSON.stringify(res.hits, null, 2));
    else print(renderEmailHits(res.hits));
    return;
  }

  if (sub === "sync") {
    const res = await usageOn400(
      ctx.client.gmailSync({
        backfill: ctx.flags.backfill,
        query: typeof ctx.flags.query === "string" ? ctx.flags.query : undefined,
        days: syncNumber(ctx.flags, "days"),
        since: typeof ctx.flags.since === "string" ? ctx.flags.since : undefined,
        max: syncNumber(ctx.flags, "max"),
        account: accountFlag(ctx.flags),
      }),
    );
    printSyncResult(res, ctx.mode);
    return;
  }

  if (sub === "read") {
    const res = await usageOn400(ctx.client.gmailMessage(messageIdArg(ctx.args), accountFlag(ctx.flags)));
    print(renderRead(res, ctx.mode));
    return;
  }

  if (sub === "attachment") {
    // The host fetches from Gmail; the files are written HERE, on the machine the human is on.
    const res = await usageOn400(
      ctx.client.gmailAttachments(
        messageIdArg(ctx.args),
        typeof ctx.flags.name === "string" ? ctx.flags.name : undefined,
        accountFlag(ctx.flags),
      ),
    );
    print(saveFetchedAttachments(res, ctx.flags, ctx.mode));
    return;
  }

  if (sub === "draft") {
    const account = draftAccount(ctx.flags, "draft");
    const res = await usageOn400(ctx.client.gmailDraftCreate(draftRequestFromFlags(ctx.flags), account));
    print(ctx.mode === "json" ? JSON.stringify(res, null, 2) : renderCreatedDraft(res));
    return;
  }

  if (sub === "drafts") {
    const account = draftAccount(ctx.flags, "drafts");
    const res = await usageOn400(ctx.client.gmailDraftList(account, ctx.flags.limit ? Number(ctx.flags.limit) : undefined));
    print(ctx.mode === "json" ? JSON.stringify(res.drafts, null, 2) : renderDraftList(res.drafts));
    return;
  }

  if (sub === "draft-edit") {
    const id = draftIdArg(ctx.args, "draft-edit");
    const account = draftAccount(ctx.flags, "draft-edit");
    const res = await usageOn400(ctx.client.gmailDraftEdit(id, draftEditFromFlags(ctx.flags), account));
    print(ctx.mode === "json" ? JSON.stringify(res, null, 2) : renderEditedDraft(res));
    return;
  }

  if (sub === "draft-delete") {
    const id = draftIdArg(ctx.args, "draft-delete");
    const account = draftAccount(ctx.flags, "draft-delete");
    if (ctx.flags.confirm !== true) refuseUnconfirmedDelete(await usageOn400(ctx.client.gmailDraftShow(id, account)));
    const res = await usageOn400(ctx.client.gmailDraftDelete(id, { confirm: true, account }));
    print(ctx.mode === "json" ? JSON.stringify(res, null, 2) : renderDeleted(res));
    return;
  }

  if (sub === "send-draft") {
    const id = sendDraftId(ctx.args);
    const account = draftAccount(ctx.flags, "send-draft");
    const hash = confirmedSendHash(ctx.flags);
    if (hash === undefined) refuseUnconfirmed(await usageOn400(ctx.client.gmailDraftShow(id, account)));
    // OB-1910: the client only carries the hash; the host re-reads the draft and decides the match.
    // A refusal on the host (stale hash, Trash) is a 400: exit 2 here too, as the local command does.
    const res = await usageOn400(ctx.client.gmailSendDraft(id, { confirm: true, hash }, account));
    print(ctx.mode === "json" ? JSON.stringify(res, null, 2) : renderSent(res));
    return;
  }

  throw new UsageError(`unknown gmail subcommand '${sub ?? ""}' (${GMAIL_SUBS})`);
}

/**
 * `ob cal` (415): agenda is a store read; sync runs on the API HOST using secret `google`.
 * Bare `ob cal` is today's agenda. An unknown sub refuses by name and does not call the API.
 */
async function apiCal(ctx: ApiCtx): Promise<void> {
  const sub = ctx.args[0];

  if (sub === "sync") {
    const res = await ctx.client.calSync({
      backfill: ctx.flags.backfill,
      since: typeof ctx.flags.since === "string" ? ctx.flags.since : undefined,
      max: syncNumber(ctx.flags, "max"),
    });
    if (ctx.mode === "json") print(JSON.stringify(res, null, 2));
    else print(`cal sync \u2014 ${res.events} events, ${res.ingested} new across ${res.calendars.join(", ")}`);
    return;
  }

  if (sub === "agenda" || sub === undefined) {
    return apiAgenda(ctx);
  }

  throw new UsageError(`unknown cal subcommand '${sub}' (sync|agenda)`);
}

/** `ob agenda` (415): today's events, same render as the local command. */
async function apiAgenda(ctx: ApiCtx): Promise<void> {
  const res = await ctx.client.calAgenda();
  if (ctx.mode === "json") print(JSON.stringify(res.events, null, 2));
  else print(renderAgenda(res.events));
}

/** A secret's value over the API, or null when the host has none (404). */
async function readSecretOrNull(ctx: ApiCtx, name: string): Promise<string | null> {
  try {
    return (await ctx.client.readSecret({ name })).value;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

/** Client creds for `google auth`, plus the stored `google` value they came from (null when flags supplied them). */
async function resolveApiGoogleClientCreds(ctx: ApiCtx): Promise<{ creds: ClientCreds; stored: string | null }> {
  const fromFlags = resolveClientCredsFromFlags(ctx.flags);
  if (fromFlags) return { creds: fromFlags, stored: null };
  let value = "";
  try {
    const res = await ctx.client.readSecret({ name: "google" });
    value = res.value;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      throw new UsageError(API_CLIENT_CREDS_USAGE);
    }
    throw e;
  }
  const creds = clientCredsFromStoredGoogleJson(value);
  if (!creds) throw new UsageError(API_CLIENT_CREDS_USAGE);
  return { creds, stored: value };
}

/**
 * `ob google` (420): SPLIT, like `secret`. `auth` is the local half: loopback
 * OAuth (browser + 127.0.0.1) RUNS here, then the minted JSON is persisted via the already-routed
 * secret API (`secret set google`) so the host store gets it. No local DB. No `~/.google_token`.
 * Unknown sub is a usage error. Creds: `--client` /
 * `--client-id` / `--client-secret`, else stored secret `google` (424).
 *
 * 1305 adds `auth-url`: the HOSTED half. The API mints a one-time state and answers with Google's
 * consent URL, so the phone can finish at /api/ob/google/callback. `auth` itself is unchanged.
 */
async function apiGoogle(ctx: ApiCtx): Promise<void> {
  const sub = ctx.args[0];
  const account = assertAccountName(typeof ctx.flags.account === "string" ? ctx.flags.account : PERSONAL_ACCOUNT);
  const secret = googleSecretName(account);
  if (sub === "auth-url") {
    // The account goes to the host in the request body and stays in the minted state, never in the URL.
    const res = await usageOn400(ctx.client.googleAuthUrl(account === PERSONAL_ACCOUNT ? {} : { account }));
    print(res.url);
    return;
  }
  if (sub !== "auth") {
    throw new UsageError(`unknown google subcommand '${sub ?? ""}' (auth|auth-url)`);
  }
  const { creds, stored: storedGoogle } = await resolveApiGoogleClientCreds(ctx);
  // The client creds come from secret google; the merge base is the account's own previous token.
  const stored = secret === "google" ? storedGoogle : await readSecretOrNull(ctx, secret);
  const { unreachableDatabase, unreachableStore } = await import("../../src/api/run.ts");
  const { scopes } = await runGoogleAuth(
    {
      db: unreachableDatabase("google"),
      store: unreachableStore("google"),
      dbPath: "",
      mode: ctx.mode,
      flags: ctx.flags,
      args: ctx.args,
    },
    {
      ...ctx.googleAuth,
      creds,
      persist: async (json) => {
        // Merge over the stored token read above (no extra call) so a response with no
        // refresh_token keeps it (OB-1916). With --client flags nothing was read: no merge.
        const value = stored
          ? JSON.stringify(mergeGoogleToken(previousGoogleToken(stored), JSON.parse(json) as GoogleToken), null, 2)
          : json;
        await ctx.client.setSecret({ name: secret, value });
      },
    },
  );
  print(googleAuthStored(account, scopes));
}

export default definePlugin({
  apiVersion: 1,
  name: "google",
  commands: {
    gmail: {
      handler: cmdGmail,
      apiHandler: apiGmail,
      help: {
        summary: "Sync, search, read, draft, edit, and send Gmail messages",
        usage: ["gmail <subcommand> [args]"],
        subcommands: {
          sync: {
            summary: "Poll Gmail into the local/Postgres store",
            usage: ["gmail sync [--account <name>] [--backfill] [--days <n>|--since <when>|--query <q>] [--max <n>]"],
            flags: [
              { flag: "--account <name>", description: "Sync only this Google account (default: every signed-in account)" },
              { flag: "--backfill", description: "Run bounded backfill (default last 30 days)" },
              { flag: "--days <n>", description: "Backfill window in days" },
              { flag: "--since <when>", description: "Start date for backfill" },
              { flag: "--query <q>", description: "Raw Gmail search query" },
              { flag: "--max <n>", description: "Max messages per run (default 500)" },
            ],
            examples: ["gmail sync", "gmail sync --account work", "gmail sync --backfill --days 14"],
          },
          search: {
            summary: "Full-text search over ingested email",
            usage: ["gmail search <query> [--account <name>]"],
            examples: ['gmail search "invoice"'],
          },
          list: {
            summary: "List recent ingested emails",
            usage: ["gmail list [--account <name>] [--since <when>] [--limit <n>]"],
            flags: [
              { flag: "--since <when>", description: "Only messages since date or duration" },
              { flag: "--limit <n>", description: "Max messages to list" },
            ],
            examples: ["gmail list --limit 20"],
          },
          read: {
            summary: "Read one email message and list its attachments",
            usage: ["gmail read <message-id> [--account <name>]"],
            examples: ["gmail read 18c9a1b2c3d4"],
          },
          attachment: {
            summary: "Download attachments from a Gmail message to this machine",
            usage: ["gmail attachment <message-id> [--account <name>] [--name <file>] [--out <dir>] [--force]"],
            flags: [
              { flag: "--name <file>", description: "Download only the named attachment" },
              { flag: "--out <dir>", description: "Output directory (default $TMPDIR/ob-gmail/<id>/)" },
              { flag: "--force", description: "Overwrite existing files" },
            ],
            examples: ["gmail attachment 18c9a1b2c3d4 --out ./downloads"],
          },
          draft: {
            summary: "Create a Gmail draft (never sends automatically)",
            usage: ["gmail draft --account <name> --to <addr> [--subject <s>] (--body <t>|--body-file <f>) [--attach <f>]..."],
            flags: [
              { flag: "--to <addr>", description: "Recipient address (required)" },
              { flag: "--subject <text>", description: "Email subject" },
              { flag: "--body <text>", description: "Plain-text body" },
              { flag: "--body-file <f>", description: "Read body from a local file" },
              { flag: "--cc <addr>", description: "CC recipient(s)" },
              { flag: "--from <addr>", description: "Verified Gmail Send-as address" },
              { flag: "--reply-to <id>", description: "Thread onto an existing message id" },
              { flag: "--attach <file>", description: "Attach a local file (repeatable, 10 MB total)" },
            ],
            examples: ['gmail draft --account personal --to alice@example.com --subject "Update" --body "See attached."'],
          },
          drafts: {
            summary: "List Gmail drafts newest first",
            usage: ["gmail drafts --account <name> [--limit <n>]"],
            flags: [{ flag: "--limit <n>", description: "Maximum drafts to list (default 20)" }],
            examples: ["gmail drafts --account personal"],
          },
          "draft-edit": {
            summary: "Modify an existing Gmail draft in place",
            usage: ["gmail draft-edit <draft-id> --account <name> [--to <addr>] [--subject <s>] [--body <t>|--body-file <f>]"],
            flags: [
              { flag: "--from <addr>", description: "Replace Send-as address" },
              { flag: "--to <addr>", description: "Replace recipient" },
              { flag: "--cc <addr>", description: "Replace or clear ('') CC" },
              { flag: "--subject <text>", description: "Replace subject" },
              { flag: "--body <text>", description: "Replace body text" },
              { flag: "--body-file <f>", description: "Replace body from a local file" },
              { flag: "--attach <file>", description: "Replace attachments (repeatable)" },
              { flag: "--no-attach", description: "Remove all attachments" },
            ],
            examples: ['gmail draft-edit r123 --account personal --subject "Revised update"'],
          },
          "draft-delete": {
            summary: "Permanently delete a Gmail draft (requires --confirm)",
            usage: ["gmail draft-delete <draft-id> --account <name> --confirm"],
            flags: [{ flag: "--confirm", description: "Required confirmation (prints preview without it)" }],
            examples: ["gmail draft-delete r123 --account personal --confirm"],
          },
          "send-draft": {
            summary: "Send an existing draft matching its preview hash",
            usage: ["gmail send-draft <draft-id> --confirm --hash <hex> --account <name>"],
            flags: [
              { flag: "--confirm", description: "Required human confirmation" },
              { flag: "--hash <hex>", description: "Draft content hash printed by preview (required)" },
            ],
            examples: ["gmail send-draft r123 --account personal --confirm --hash a1b2c3d4"],
          },
        },
        examples: ["gmail list --limit 10", "gmail list --account work", "gmail drafts --account personal", "gmail search invoice"],
        notes: ["Served over the API: runs on the host using stored secret 'google'."],
      },
    },
    cal: {
      handler: cmdCal,
      apiHandler: apiCal,
      help: {
        summary: "Sync Google Calendar events and view today's agenda",
        usage: ["cal sync [--backfill] [--since <when>] [--max <n>]", "cal agenda"],
        subcommands: {
          sync: {
            summary: "Poll Google Calendar into the store",
            usage: ["cal sync [--backfill] [--since <when>] [--max <n>]"],
            flags: [
              { flag: "--backfill", description: "Full sync over the window" },
              { flag: "--since <when>", description: "Widen sync start date (default 30d)" },
              { flag: "--max <n>", description: "Max events per calendar (default 500)" },
            ],
            examples: ["cal sync"],
          },
          agenda: {
            summary: "Print today's calendar events",
            usage: ["cal agenda"],
            examples: ["cal agenda"],
          },
        },
        examples: ["cal agenda", "cal sync"],
        notes: ["Served over the API: runs on the host using stored secret 'google'."],
      },
    },
    agenda: {
      handler: cmdAgenda,
      apiHandler: apiAgenda,
      help: {
        summary: "Print today's calendar agenda (shorthand for cal agenda)",
        usage: ["agenda"],
        examples: ["agenda", "agenda --json"],
      },
    },
    google: {
      handler: cmdGoogle,
      apiHandler: apiGoogle,
      help: {
        summary: "Authenticate Google OAuth locally or via hosted consent URL",
        usage: ["google auth [--account <name>] [flags]", "google auth-url [--account <name>]"],
        subcommands: {
          auth: {
            summary: "Run loopback OAuth on this machine and store secret 'google'",
            usage: ["google auth [--account <name>] [--client <json> | --client-id <id> --client-secret <s>] [--scopes <csv>]"],
            flags: [
              { flag: "--account <name>", description: "Sign in another Google account; its token goes to secret google-account-<name> (default: personal, secret google)" },
              { flag: "--client <file>", description: "Path to Google client_secret.json" },
              { flag: "--client-id <id>", description: "OAuth client id" },
              { flag: "--client-secret <s>", description: "OAuth client secret" },
              { flag: "--scopes <csv>", description: "Override default gmail.modify + calendar scopes" },
            ],
            examples: ["google auth --client client_secret.json"],
            notes: ["Split over API: runs browser/loopback on this machine and persists via host secret store."],
          },
          "auth-url": {
            summary: "Print a hosted OAuth authorize URL served by the API host",
            usage: ["google auth-url [--account <name>]"],
            examples: ["google auth-url", "google auth-url --account work"],
            notes: ["Served over the API: mints a one-time state for tap-to-reauth on any device."],
          },
        },
        examples: ["google auth", "google auth --account work", "google auth-url"],
      },
    },
  },
});
