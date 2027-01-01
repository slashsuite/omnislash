
import { closeSync, fsyncSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";

type Config = { dir: string; served: string; token: string; origin: string; resolve: string; now: number };
type Command = (args: string[], input?: string) => { code: number; out: string };
const repo = "slashsuite/omnislash";
const workflow = 422445647;
const curl = ["curl", "-q", "--silent", "--noproxy", "*", "--proto", "=https", "--connect-timeout", "4", "--max-time", "12", "--max-filesize", "2000000", "--write-out", "\n%{http_code}"];

function read(path: string) {
  try { return readFileSync(path, "utf8").trim(); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return undefined;
  }
}

function sync(path: string) {
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function save(dir: string, path: string, value: string) {
  writeFileSync(path + ".tmp", value, { mode: 0o600 });
  sync(path + ".tmp");
  renameSync(path + ".tmp", path);
  sync(dir);
}

function response({ code, out }: ReturnType<Command>) {
  const split = out.lastIndexOf("\n");
  const status = code || split < 0 ? 0 : Number(out.slice(split + 1));
  try { return { status, body: JSON.parse(out.slice(0, split)) }; }
  catch { return { status, body: null }; }
}

function positive(n: unknown) { return Number.isSafeInteger(n) && Number(n) > 0; }
/** With callers holding the external flock, matching records or interrupted
 * temporary files block another start even if unreadable. */
function reserved(dir: string, sha: string) {
  return readdirSync(dir).some(name => name === sha || name.startsWith(sha + "-") || name.startsWith(sha + "."));
}
/** The CLI exits zero on returned messages, including deferrals and ambiguous POSTs, and exits one on caught exceptions from configuration, commands or state. */
export function tick(c: Config, exec: Command, args: string[] = []): string {
  const dry = args.length === 1 && args[0] === "--dry-run";
  const manual = args[0] === "--manual-sha";
  if (manual ? args.length !== 2 || !/^[0-9a-f]{40}$/.test(args[1]!) : args.length && !dry) {
    throw Error("invalid arguments");
  }
  function served() {
    const marker = read(c.served);
    if (!marker || !/^[0-9a-f]{40}$/.test(marker)) throw Error("invalid served marker");
    return marker;
  }
  function tip() {
    const result = exec(["git", "-C", "/opt/omnislash", "ls-remote", "origin", "refs/heads/main"]);
    if (result.code) return;
    return /^([0-9a-f]{40})\trefs\/heads\/main$/.exec(result.out.trim())?.[1];
  }
  const sha = tip();
  if (!sha) return "main unavailable";
  if (manual && args[1] !== sha) return "not current main";
  if (served() === sha) return "already served";
  if (reserved(c.dir, sha)) return sha + " reserved, check dispatch evidence";
  const poll = c.dir + "/poll";
  const saved = read(poll);
  if (saved !== undefined) {
    const prior = JSON.parse(saved);
    if (!positive(prior?.until) || (prior.sha !== "*" &&
      (typeof prior.sha !== "string" || !/^[0-9a-f]{40}$/.test(prior.sha)))) throw Error("invalid cooldown");
    if (!manual && prior.until > c.now && (prior.sha === sha || prior.sha === "*")) return "waiting";
  }
  function defer(message: string, minutes = 10, global = false) {
    if (!dry && !manual) save(c.dir, poll, JSON.stringify({ sha: global ? "*" : sha, until: c.now + minutes * 60000 }));
    return sha + " " + message;
  }
  function github(path: string) {
    const { status, body } = response(exec([...curl, "https://api.github.com/repos/" + repo + "/actions/" + path]));
    if (status === 403 || status === 429) return defer("GitHub limit", 60, true);
    if (status !== 200 || !body || typeof body !== "object") return defer("GitHub unavailable", 2);
    return body;
  }
  function latest() {
    const list = github(`workflows/${workflow}/runs?branch=main&event=push&head_sha=${sha}&per_page=100`);
    if (typeof list === "string") return list;
    const runs = list.workflow_runs;
    if (Array.isArray(runs) && !runs.length && list.total_count === 0) return defer("awaiting CI", 2);
    if (!Array.isArray(runs) || !runs.length || runs.length !== list.total_count ||
      !runs.every(r => positive(r?.id) && positive(r.run_attempt) && positive(r.run_number) &&
        r.head_sha === sha && r.head_branch === "main" && r.event === "push" &&
        r.workflow_id === workflow && r.path === ".github/workflows/ci.yml" &&
        r.repository?.full_name === repo && r.head_repository?.full_name === repo) ||
      new Set(runs.map(r => r.id)).size !== runs.length ||
      new Set(runs.map(r => r.run_number)).size !== runs.length) return defer("missing or invalid CI evidence");
    return runs.sort((a, b) => b.run_number - a.run_number)[0]!;
  }
  const run = manual ? null : latest();
  if (typeof run === "string") return run;

  const api = new URL(c.origin);
  const prefix = api.hostname + ":" + (api.port || "443") + ":";
  if (api.protocol !== "https:" || api.origin !== c.origin || /(^|\.)github\.com\.*$/.test(api.hostname) ||
    (c.resolve && (!c.resolve.startsWith(prefix) || !isIP(c.resolve.slice(prefix.length))))) throw Error("invalid local origin");
  const token = read(c.token);
  if (!token || !/^[!-~]+$/.test(token)) throw Error();
  if (run) {
    const current = latest();
    if (typeof current === "string") return current;
    if (current.id !== run.id || current.run_attempt !== run.run_attempt ||
      current.run_number !== run.run_number) return defer("CI changed", 2);
  }
  if (tip() !== sha || served() === sha) return defer("superseded or served", 2);
  if (reserved(c.dir, sha)) return sha + " reserved, check dispatch evidence";
  if (dry) return "would deploy " + sha;

  const path = c.dir + "/" + sha;
  const record = {
    version: 1, requestId: crypto.randomUUID(), sha, source: manual ? "manual" : "push",
    runId: run?.id ?? null, attempt: run?.run_attempt ?? null, time: new Date(c.now).toISOString(),
  };
  save(c.dir, path, JSON.stringify({ ...record, state: "intent" }));
  const post = exec([...curl, ...(c.resolve ? ["--resolve", c.resolve] : []),
    "--header", "@-", "--header", "Content-Type: application/json", "--data", JSON.stringify({ sha }),
    api.origin + "/api/ob/deploys/run"], "Authorization: Bearer " + token + "\nX-Omnislash-Deploy-Request: " + record.requestId + "\n");
  const { status, body } = response(post);
  if ([6, 7].includes(post.code) || (status === 409 &&
    body?.error?.message === "a live deploy is already running; run this again after it finishes (ob deploy status)")) {
    unlinkSync(path);
    sync(c.dir);
    return defer("busy or unreachable", 1);
  }
  if (status >= 200 && status < 300 && body?.kicked === true) {
    save(c.dir, path, JSON.stringify({ ...record, state: "accepted" }));
    return sha + " accepted";
  }
  return sha + " ambiguous POST, investigate before recovery";
}

if (import.meta.main) {
  try {
    const env = process.env;
    console.log(tick({
      dir: "/var/lib/omnislash-ci-deploy", served: "/var/lib/omnislash/deploy-served-sha",
      origin: env.CI_DEPLOY_ORIGIN!, token: env.CI_DEPLOY_TOKEN_FILE!, resolve: env.CI_DEPLOY_RESOLVE ?? "",
      now: Date.now(),
    }, (args, input) => {
      const child = Bun.spawnSync(args, { timeout: 15000, stderr: "ignore", stdin: input ? Buffer.from(input) : "ignore" });
      return { code: child.exitCode ?? -1, out: child.stdout.toString() };
    }, Bun.argv.slice(2)));
  } catch {
    console.error("CI deploy failed, check configuration and durable intent before recovery");
    process.exitCode = 1;
  }
}
