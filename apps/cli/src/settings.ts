import type { Database } from "bun:sqlite";
import { and, eq } from "drizzle-orm";
import { getConfig } from "./config.ts";
import { nowIso } from "./db.ts";
import { orm } from "./db/orm.ts";
import { asStore, type Store } from "./db/store.ts";
import { config } from "./db/schema.ts";
import { HEADLESS_MODEL } from "./headless-run.ts";

export const DEFAULTS: Record<string, string> = {
  jasper_signin_domain: "",
  jasper_directory_subject: "",
  jasper_oidc_issuer: "https://accounts.google.com",
  github_login: "",

  branch_age_days: "3",
  alert_pr_unreviewed_hours: "24",
  alert_aging_days: "5",
  alert_blocked_days: "3",



  alert_job_failures: "3",



  alert_job_stale_multiple: "3",
  alert_job_stale_floor_hours: "24",



  alert_job_interruptions: "3",



  alert_job_ignore: "",

  backup_repo: "",

  github_webhook_url: "",



  wayfinder_repo: "",




  spinoff_agent_cmd: "claude --dangerously-skip-permissions --model claude-opus-5 --effort medium",




  architect_cmd: 'claude --dangerously-skip-permissions "/ob-architect"',






  spinoff_engine: "claude",






  opencode_spinoff_agent_cmd: ".opencode/spinoff-tui.sh",


  headless_model: HEADLESS_MODEL,






  opencode_architect_cmd: ".opencode/architect-tui.sh",

  ha_host: "",
  ha_user: "root",

  ha_notify_service: "",

  ha_token_path: "~/.ha_token",

  github_key_path: "~/.github_key",


  google_token_path: "~/.google_token",

  google_calendar_ids: "primary",


  whatsapp_db_path: "~/dev/whatsapp-mcp/whatsapp-bridge/store/messages.db",




  whatsapp_contacts_db_path: "",







  whatsapp_qr_path: "",
  whatsapp_bridge_url: "http://127.0.0.1:8080",
  whatsapp_bridge_token_path: "~/dev/whatsapp-mcp/whatsapp-bridge/store/.bridge-token",


  whatsapp_outbox_dir: "~/.local/share/whatsapp-mcp/outbox",



  whatsapp_media_cache_dir: "",



  whatsapp_avatar_cache_dir: "",







  whisper_bin_path: "whisper-cli",
  whisper_model: "",
  ffmpeg_bin_path: "ffmpeg",

  whisper_engine: "",








  vision_engine: "",
  vision_model: "mlx-community/Qwen2.5-VL-7B-Instruct-4bit",
  vision_bin_path: "mlx_vlm.generate",
  vision_timeout: "300000",



  spinoff_launcher: "t3",




  spinoff_launcher_by_repo: "{}",



  demo_env_by_repo: "{}",






  spinoff_tier_models: "",



  repo_checkouts: "{}",



  whatsapp_bridge_bin: "~/dev/whatsapp-mcp/whatsapp-bridge/whatsapp-bridge",




  self_bio: "",




  web_bind: "127.0.0.1",



  team_server: "false",





  web_tls_cert: "",
  web_tls_key: "",



  tls_domain: "",

  tls_email: "",

  tls_dir: "/etc/omnislash/tls",


  tls_renew_days: "30",


  lego_bin: "lego",
};










function sqliteSetting(db: Database, key: string): string | null {
  const row = orm(db).select({ value: config.value }).from(config).where(eq(config.key, key)).get();
  return row ? row.value : null;
}

/**
 * The opencode architect command: the stored value, else the default. The key is new in OB-2256, so no
 * pre-433 default was ever stored under it and there is nothing to upgrade.
 */
export function effectiveOpencodeArchitectCmd(stored: string | null): string {
  return stored ?? DEFAULTS.opencode_architect_cmd!;
}

/** Pre-815 default: V2 `--prompt` filled the composer and never submitted. */
export const LEGACY_OPENCODE_SPINOFF_AGENT_CMDS = ["opencode --auto"] as const;
export const LEGACY_OPENCODE_SPINOFF_AGENT_CMD = LEGACY_OPENCODE_SPINOFF_AGENT_CMDS[0];

export function effectiveOpencodeSpinoffAgentCmd(stored: string | null): string {
  if (stored === null || (LEGACY_OPENCODE_SPINOFF_AGENT_CMDS as readonly string[]).includes(stored)) {
    return DEFAULTS.opencode_spinoff_agent_cmd!;
  }
  return stored;
}

export function setting(db: Database, key: string): string {
  const raw = sqliteSetting(db, key);
  if (key === "opencode_architect_cmd") return effectiveOpencodeArchitectCmd(raw);
  if (key === "opencode_spinoff_agent_cmd") return effectiveOpencodeSpinoffAgentCmd(raw);
  return raw ?? DEFAULTS[key] ?? "";
}
/** The store-aware form of `setting()`, for ported callers. Same precedence: row, then DEFAULTS, then "". */
export async function settingFor(db: Database | Store, key: string): Promise<string> {
  const raw = await getConfig(asStore(db), key);
  if (key === "opencode_architect_cmd") return effectiveOpencodeArchitectCmd(raw);
  if (key === "opencode_spinoff_agent_cmd") return effectiveOpencodeSpinoffAgentCmd(raw);
  return (raw ?? DEFAULTS[key] ?? "") as string;
}

/** The store-aware form of `settingNum()`. */
export async function settingNumFor(db: Database | Store, key: string): Promise<number> {
  return Number(await settingFor(db, key));
}
/**
 * Read a sync cursor (337), or null when none is set. `ob log list` reads the standup cursor to decide
 * its default `--since`.
 */
export async function getCursorFor(db: Database | Store, key: string): Promise<string | null> {
  const s = asStore(db);
  const rows = (await s.q
    .select({ value: s.t.skillCursor.value })
    .from(s.t.skillCursor)
    .where(and(eq(s.t.skillCursor.skill, "omnislash"), eq(s.t.skillCursor.key, key)))
    .limit(1)) as Array<{ value: string }>;
  return rows[0]?.value ?? null;
}
/**
 * Advance a sync cursor (337). Every sync job advances one, so this is what stops an ingest run from
 * re-reading its whole window every time. */
export async function setCursorFor(db: Database | Store, key: string, value: string): Promise<void> {
  const s = asStore(db);
  const now = nowIso();
  await s.q
    .insert(s.t.skillCursor)
    .values({ skill: "omnislash", key, value, updatedAt: now })
    .onConflictDoUpdate({
      target: [s.t.skillCursor.skill, s.t.skillCursor.key],
      set: { value, updatedAt: now },
    });
}

/** Which "since" an incremental sync should use, given the stored cursor. PURE. */
function decideSince(
  cursor: string | null,
  flagSince: string | undefined,
  backfill: boolean,
): string {
  if (flagSince) return normalizeSince(flagSince);
  if (!backfill && cursor) return cursor;

  return new Date(Date.now() - 183 * 24 * 3600 * 1000).toISOString();
}

/** Resolve the effective "since" for an incremental sync: explicit flag > cursor > backfill window. */
export async function resolveSince(
  store: Store,
  cursorKey: string,
  flagSince: string | undefined,
  backfill: boolean,
): Promise<string> {
  return decideSince(backfill ? null : await getCursorFor(store, cursorKey), flagSince, backfill);
}

/** Normalize a `--since` value (ISO, YYYY-MM-DD, or "-Nd") to an absolute ISO-8601 instant. */
export function normalizeSince(s: string): string {

  const rel = s.match(/^-(\d+)d$/);
  if (rel) return new Date(Date.now() - Number(rel[1]) * 24 * 3600 * 1000).toISOString();
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return d.toISOString();
  return s;
}
