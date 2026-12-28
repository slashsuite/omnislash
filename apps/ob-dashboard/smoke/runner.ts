import { dlopen } from "bun:ffi";
import { createHash } from "node:crypto";
import { closeSync, existsSync, ftruncateSync, mkdirSync, openSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Only fixed diagnostics may cross the report boundary. Native errors can contain URLs or secrets.
export class Refusal extends Error {}

export const browserArgs = ["--headless", "--chrome-variant", "headless-shell"] as const;
export const version = "0.8.1";
export const production = "https://omnislash.madangryscientist.com:5070";
const asset = `https://github.com/antithesishq/bombadil/releases/download/v${version}/bombadil-x86_64-linux`;
const digest = "5a776ff47bf7408dda3878abd13b8e7757bdf05ec3a7249fcb95b9764181023f";

function verify(data: Uint8Array) {
  if (createHash("sha256").update(data).digest("hex") !== digest) throw new Refusal("Bombadil checksum");
}

export async function binary(local?: string) {
  if (process.platform !== "linux" || process.arch !== "x64") throw new Refusal("Unsupported platform");
  const dir = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "omnislash/bombadil", version);
  const path = local ?? join(dir, "bombadil");
  if (local === undefined && !existsSync(path)) {
    const response = await fetch(asset);
    if (!response.ok) throw new Refusal("Bombadil download");
    const data = await response.bytes();
    verify(data);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = join(dir, crypto.randomUUID());
    writeFileSync(temp, data, { mode: 0o700, flag: "wx" });
    renameSync(temp, path);
  }
  verify(await Bun.file(path).bytes());
  return path;
}

// Kernel releases the lock even on a crash. Keep the inode to avoid an unlink race.
export function lock(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const libc = dlopen("libc.so.6", { flock: { args: ["int", "int"], returns: "int" } });
  const fd = openSync(join(dir, "smoke.lock"), "a", 0o600);
  try {
    if (libc.symbols.flock(fd, 2 | 4) !== 0) throw new Refusal("Smoke already running");
    ftruncateSync(fd);
    writeFileSync(fd, String(process.pid));
    return () => closeSync(fd);
  } catch (error) {
    closeSync(fd);
    throw error;
  } finally {
    libc.close();
  }
}

export const validSha = (sha: string) => /^[0-9a-f]{40}$/.test(sha);

export function target(origin: string, store?: string) {
  if (origin === production && store === undefined) return new URL(origin);
  if (store?.trim() && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)) return new URL(origin);
  throw new Refusal("Invalid origin or store");
}

export async function checkBuild(response: Response, sha: string) {
  if (!validSha(sha) || response.status !== 200) throw new Refusal("Build unavailable");
  const commits: (string | null)[] = [];
  await new HTMLRewriter().on('head meta[name="build-commit"]', {
    element(el) { commits.push(el.getAttribute("content")); },
  }).transform(response).text();
  if (commits.length !== 1 || commits[0] !== sha) throw new Refusal("Unexpected build");
}

export function identity(raw: string) {
  const domain = raw.trim();
  if (!domain) throw new Refusal("Sign-in disabled");
  return { google_sub: "jasper-smoke", name: "Jasper smoke test", email: `jasper-smoke@${domain}`, hd: domain };
}

const properties = new Set(["jasperHydrates", "stayedSignedIn", "noHttpErrorCodes", "noUncaughtExceptions",
  "noUnhandledPromiseRejections", "noConsoleErrors", "markerPersists"]);

type Metadata = {
  action?: { Custom?: { name: string } };
  snapshots: { name: string; value: unknown }[];
  violations: { name: string }[];
};

export function verdict(exit: number | null, trace?: string, run?: { saved: string | null; runId: string }) {
  const names = run ? ["testHome", "form", "save", "intake", "projects", "scoping", "gate", "testSteering"] : ["home", "steering"];
  const steps = names.map(name => ({ name, reached: false, completed: false }));
  const violations: { name: string }[] = [];
  let states = 0;
  for (const line of trace?.split("\n") ?? []) {
    if (!line.trim()) continue;
    const m: Metadata = JSON.parse(line).metadata;
    states++;
    if (run) {
      const action = m.action?.Custom?.name;
      const page = m.snapshots.find(s => s.name === "testPage")?.value as
        { done: string; key: string; title: string; redirected: boolean } | undefined;
      const next = steps.find(s => !s.completed);
      if (page?.redirected || (action && (action !== "journey:" + next?.name || next?.reached))) {
        if (!violations.some(v => v.name === "unexpectedAction")) violations.push({ name: "unexpectedAction" });
      }
      if (next) {
        next.reached ||= action === "journey:" + next.name;
        next.completed = next.reached && page?.done === next.name &&
          page.title === "Synthetic label request " + run.runId &&
          (["testHome", "form"].includes(next.name) || (!!run.saved && page.key === run.saved));
      }
    } else for (const step of steps) {
      step.reached ||= m.action?.Custom?.name === "journey:" + step.name;
      step.completed ||= step.reached && m.snapshots.some(s => s.name === step.name + "Done" && s.value === true);
    }
    for (const violation of m.violations) {
      const name = properties.has(violation.name) ? violation.name : "unknown";
      if (!violations.some(v => v.name === name)) violations.push({ name });
    }
  }
  const missing = steps.find(s => !s.completed);
  const error = !states || (exit !== 0 && exit !== 2);
  const result = error ? "error" : exit === 2 || violations.length || missing ? "fail" : "pass";
  const failed_step = error ? (exit === 1 ? "bombadil" : "trace") :
    violations[0]?.name ?? missing?.name ?? (exit === 2 ? "property" : null);
  return { steps, violations, states, bombadil_exit: exit, result, failed_step };
}

export async function readTrace(bin: string, path: string) {
  if (!existsSync(path)) return;
  const proc = Bun.spawn([bin, "trace", path, "--json"], { stderr: "ignore", stdout: "pipe" });
  const lines = await new Response(proc.stdout).text();
  if (await proc.exited === 0) return lines;
}
