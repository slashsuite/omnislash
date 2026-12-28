import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { resolveDbPath } from "../../cli/src/db.ts";
import { getStore, sqliteStoreFor } from "../../cli/src/db/store.ts";
import { createSigninSession, revokeSmokeSession, journeySession } from "../../cli/src/jasper-signin.ts";
import { finishJourney, journeyRequest } from "../../cli/src/jasper-smoke.ts";
import { staffDirectoryFor } from "../../cli/src/staff-admin.ts";
import { settingFor } from "../../cli/src/settings.ts";
import { binary, browserArgs, checkBuild, identity, lock, readTrace, Refusal, target, validSha, verdict } from "./runner.ts";

process.umask(0o077);
const root = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "omnislash/smoke");
const started_at = new Date().toISOString();
let revision: string | null = null;
let origin_host: string | null = null;
let trace: string | null = null;
let report: string | undefined;
let phase = "arguments";
let outcome = verdict(null);
let interrupted = false;
let child: Bun.Subprocess | undefined;
function interrupt() {
  interrupted = true;
  child?.kill();
}

function testStore(path: string) {
  const file = statSync(path);
  const live = statSync(resolveDbPath(), { throwIfNoEntry: false });
  if (!file.isFile() || (live && file.dev === live.dev && file.ino === live.ino)) throw new Refusal("Invalid test store");
  return sqliteStoreFor(new Database(resolve(path), { readwrite: true, create: false }));
}

async function run() {
  const { values } = parseArgs({ options: {
    origin: { type: "string" }, "expect-sha": { type: "string" }, "time-limit": { type: "string", default: "1m" },
    "test-journey": { type: "boolean" }, report: { type: "string" }, "test-store": { type: "string" }, bombadil: { type: "string" },
  } });
  report = values.report;
  const sha = values["expect-sha"] ?? "";
  if (!validSha(sha)) throw new Refusal("Invalid revision");
  revision = sha;
  const path = values["test-store"];
  const url = target(values.origin ?? "", path);
  origin_host = url.host;
  phase = "build";
  await checkBuild(await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15000) }), sha);
  phase = "lock";
  const unlock = lock(root);
  try {
    phase = "store";
    const store = path ? testStore(path) : await getStore({ migrate: false });
    try {
      phase = "domain";
      const person = identity(await settingFor(store, "jasper_signin_domain"));
      phase = "binary";
      const bin = await binary(values.bombadil);
      if (values["test-journey"]) {
        phase = "bombadil";
        const shell = Bun.which("chrome-headless-shell");
        if (!shell || createHash("sha256").update(await Bun.file(shell).bytes()).digest("hex") !==
          "62404d328d63a83b1c99116d53f3df17e51b9e7a2804edb9d7b99c829b63c06f") throw new Refusal("bombadil");
      }
      phase = "trace";
      const dir = join(root, started_at + "-" + process.pid);
      mkdirSync(dir, { mode: 0o700 });
      const runs = readdirSync(root, { withFileTypes: true })
        .filter(d => d.isDirectory() && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z-\d+$/.test(d.name))
        .map(d => d.name).sort().reverse();
      for (const old of runs.slice(5)) rmSync(join(root, old), { recursive: true });
      trace = join(dir, "trace");
      const journey = values["test-journey"] ? journeySession() : null;
      let saved: string | null = null;
      const token = journey?.token ?? randomBytes(32).toString("hex");
      // Bombadil 0.8.1 rejects SameSite. Chrome applies its default Lax policy.
      const cookie = `jasper_session=${token}; Path=/; HttpOnly` + (path ? "" : "; Secure");
      phase = "session";
      process.on("SIGINT", interrupt);
      process.on("SIGTERM", interrupt);
      try {
        await createSigninSession(store, person, token);
        phase = "preflight";
        let start = "/projects/my-work";
        if (journey) {
          const fields = await journeyRequest(store, staffDirectoryFor(store), token, person.hd);
          start = "/projects/test/my-work#" + encodeURIComponent(JSON.stringify(fields));
        }
        phase = "bombadil";
        if (interrupted) throw new Refusal("Interrupted");
        child = Bun.spawn([bin, "browser", "test", url.origin + start, join(import.meta.dir, "spec.ts"),
          ...browserArgs, "--time-limit", values["time-limit"], "--output-path", trace,
          "--allow-url", url.origin + "/projects*", "--cookie", cookie], {
          env: { ...process.env, CHROME: undefined, NO_SANDBOX: undefined }, stdout: "ignore", stderr: "ignore",
        });
        outcome.bombadil_exit = await child.exited;
        child = undefined;
      } finally {
        const previous = phase;
        phase = "cleanup";
        await revokeSmokeSession(store, token);
        if (journey) saved = await finishJourney(store, journey.runId);
        phase = previous;
      }
      phase = "trace";
      if (existsSync(trace)) chmodSync(trace, 0o600);
      outcome = verdict(outcome.bombadil_exit, await readTrace(bin, trace), journey ? { saved, runId: journey.runId } : undefined);
    } finally {
      await store.close();
    }
  } finally {
    unlock();
  }
}

try {
  await run();
  if (interrupted) throw new Refusal("Interrupted");
} catch (error) {
  outcome.result = "error";
  outcome.failed_step = error instanceof Refusal ? error.message : phase;
}
const data = { revision, origin_host, started_at, finished_at: new Date().toISOString(), ...outcome, trace };
if (report !== undefined) {
  try { writeFileSync(report, JSON.stringify(data) + "\n"); }
  catch { data.result = "error"; data.failed_step = "report"; }
}
console.log(JSON.stringify(data));
process.exitCode = data.result === "pass" ? 0 : data.result === "fail" ? 2 : 1;
