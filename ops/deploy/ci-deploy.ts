import { closeSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";

type Config = { dir: string; served: string; token: string; origin: string; resolve: string; dry: boolean; now: number };
type Command = (args: string[], input?: string) => { code: number; out: string };
const repo = "slashsuite/omnislash";
const workflow = 422445647;
const curl = ["curl", "-q", "--silent", "--noproxy", "*", "--proto", "=https", "--connect-timeout", "4", "--max-time", "12", "--max-filesize", "2000000", "--write-out", "\n%{http_code}"];

function read(path: string) {
  try { return readFileSync(path, "utf8").trim(); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return "";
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
function green(item: { status: string; conclusion: string }) {
  return item.status === "completed" && item.conclusion === "success";
}

export function tick(c: Config, exec: Command): string {
  function tip() {
    const result = exec(["git", "-C", "/opt/omnislash", "ls-remote", "origin", "refs/heads/main"]);
    if (result.code) return;
    return /^([0-9a-f]{40})\trefs\/heads\/main$/.exec(result.out.trim())?.[1];
  }
  const sha = tip();
  if (!sha) return "main unavailable";
  if (read(c.served) === sha) return "already served";
  const poll = c.dir + "/poll";
  const prior = JSON.parse(read(poll) || "{}");
  if (prior.until > c.now && (prior.sha === sha || prior.sha === "*")) return "waiting";
  function defer(message: string, minutes = 10, global = false) {
    if (!c.dry) save(c.dir, poll, JSON.stringify({ sha: global ? "*" : sha, until: c.now + minutes * 60000 }));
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
      new Set(runs.map(r => r.run_number)).size !== runs.length) return defer("missing or invalid CI evidence");
    const run = runs.sort((a, b) => b.run_number - a.run_number)[0];
    if (run.status !== "completed") return defer("CI pending", 2);
    if (!green(run)) return defer("CI unsuccessful");
    return run;
  }
  const run = latest();
  if (typeof run === "string") return run;
  const key = sha + "-" + run.id + "-" + run.run_attempt;
  const path = c.dir + "/" + key;
  const previous = read(path);
  if (previous) return defer(key + (previous === "accepted" ? " accepted" : " ambiguous intent") + ", awaiting service or new green attempt");
  const result = github(`runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
  if (typeof result === "string") return result;
  const jobs = result.jobs;
  if (!Array.isArray(jobs) || jobs.length !== result.total_count ||
    !["gate", "tla"].every(name => {
      const matches = jobs.filter(j => j?.name === name);
      const job = matches[0];
      return matches.length === 1 && job.run_id === run.id && job.run_attempt === run.run_attempt &&
        job.head_sha === sha && green(job);
    })) return defer("required jobs unproven");

  const api = new URL(c.origin);
  const prefix = api.hostname + ":" + (api.port || "443") + ":";
  if (api.protocol !== "https:" || api.origin !== c.origin || /(^|\.)github\.com\.*$/.test(api.hostname) ||
    (c.resolve && (!c.resolve.startsWith(prefix) || !isIP(c.resolve.slice(prefix.length))))) throw Error("invalid local origin");
  const token = read(c.token);
  if (!/^[!-~]+$/.test(token)) throw Error();
  const current = latest();
  if (typeof current === "string") return current;
  if (current.id !== run.id || current.run_attempt !== run.run_attempt) return defer("CI changed", 2);
  if (tip() !== sha || read(c.served) === sha) return "superseded or served";
  if (c.dry) return "would deploy " + key;

  save(c.dir, path, "intent");
  const post = exec([...curl, ...(c.resolve ? ["--resolve", c.resolve] : []),
    "--header", "@-", "--header", "Content-Type: application/json", "--data", JSON.stringify({ sha }),
    api.origin + "/api/ob/deploys/run"], "Authorization: Bearer " + token + "\n");
  const { status, body } = response(post);
  if ([6, 7].includes(post.code) || (status === 409 &&
    body?.error?.message === "a live deploy is already running; run this again after it finishes (ob deploy status)")) {
    unlinkSync(path);
    sync(c.dir);
    return defer("busy or unreachable", 1);
  }
  if (status >= 200 && status < 300 && body?.kicked === true) {
    save(c.dir, path, "accepted");
    return defer(key + " accepted");
  }
  return defer(key + " ambiguous POST, require new green attempt if unserved");
}

if (import.meta.main) {
  try {
    const env = process.env;
    if (Bun.argv.length > 2 && (Bun.argv.length !== 3 || Bun.argv[2] !== "--dry-run")) throw Error();
    console.log(tick({
      dir: "/var/lib/omnislash-ci-deploy", served: "/var/lib/omnislash/deploy-served-sha",
      origin: env.CI_DEPLOY_ORIGIN!, token: env.CI_DEPLOY_TOKEN_FILE!, resolve: env.CI_DEPLOY_RESOLVE ?? "",
      dry: Bun.argv[2] === "--dry-run", now: Date.now(),
    }, (args, input) => {
      const child = Bun.spawnSync(args, { timeout: 15000, stderr: "ignore", stdin: input ? Buffer.from(input) : "ignore" });
      return { code: child.exitCode ?? -1, out: child.stdout.toString() };
    }));
  } catch {
    console.error("CI deploy failed, check configuration and durable intent before recovery");
    process.exitCode = 1;
  }
}
