import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { AppError, UsageError } from "../../../apps/cli/src/errors.ts";
import { claimNext, mergePorts, parseRouteSrc, parseSs, type PortsIo } from "../../../apps/cli/src/ports.ts";
import type { LeaseStatusRow } from "./lease.ts";
import { beforeBranchOf, beforeWorktreeOf, demoHolder, refuseStaleDemoWorktree, resolveDemoSha, type DemoSh } from "./spinoff-demo.ts";

// A demo can run two copies of a repo side by side: the after copy at the row's worktree (base_sha) and, when
// the row has demo_before_sha, a before copy at <worktree>-before on branch <branch>-before. Each copy gets its
// own ports from the shared dev range, leased to demo:<ref>:<side> for a week, and an env file in its root that
// says which side it is, which ports it has and the address the owner opens it at. Everything here runs on the
// machine that makes the worktrees: the leases cross the API through the PortsIo lease halves.

/** The file each demo copy gets in its root. It holds no secrets. */
const DEMO_ENV_FILE = ".ob-demo.env";
/** How long a demo copy holds its ports: a demo stays up until the owner ends it. */
const DEMO_LEASE_TTL_S = 7 * 24 * 60 * 60;
const NAME = /^[A-Z_][A-Z0-9_]*$/;
const RESERVED = ["OB_DEMO_SIDE", "OB_DEMO_HOST"];

export type DemoSide = "after" | "before";

/** One repo's demo env: the port names each copy leases, the templated values, and the longest path allowed. */
export interface DemoEnvSpec {
  ports: string[];
  env: Record<string, string>;
  maxPathBytes: number | null;
}

const DEFAULT_SPEC: DemoEnvSpec = { ports: ["PORT"], env: {}, maxPathBytes: null };

function templateNames(value: string): string[] {
  return [...value.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]!);
}

function specOf(repo: string, raw: unknown): DemoEnvSpec {
  const at = `demo_env_by_repo[${repo}]`;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new UsageError(`${at} must be an object with ports, env and maxPathBytes`);
  const o = raw as Record<string, unknown>;
  for (const key of Object.keys(o)) {
    if (!["ports", "env", "maxPathBytes"].includes(key)) throw new UsageError(`${at}: unknown key '${key}' (ports|env|maxPathBytes)`);
  }
  let ports = DEFAULT_SPEC.ports;
  if (o.ports !== undefined) {
    if (!Array.isArray(o.ports) || o.ports.length === 0) throw new UsageError(`${at}.ports must be a non-empty array of names`);
    ports = o.ports.map((p) => {
      if (typeof p !== "string" || !NAME.test(p)) throw new UsageError(`${at}.ports: '${String(p)}' is not a name (A-Z, 0-9 and _, not starting with a digit)`);
      return p;
    });
    const dup = ports.find((p, i) => ports.indexOf(p) !== i);
    if (dup) throw new UsageError(`${at}.ports names ${dup} twice`);
  }
  const env: Record<string, string> = {};
  if (o.env !== undefined) {
    if (o.env === null || typeof o.env !== "object" || Array.isArray(o.env)) throw new UsageError(`${at}.env must be an object of NAME -> template`);
    for (const [name, value] of Object.entries(o.env)) {
      if (!NAME.test(name)) throw new UsageError(`${at}.env: '${name}' is not a name (A-Z, 0-9 and _, not starting with a digit)`);
      if (RESERVED.includes(name) || ports.includes(name)) throw new UsageError(`${at}.env: ${name} is already written by the demo (${[...RESERVED, ...ports].join(", ")})`);
      if (typeof value !== "string") throw new UsageError(`${at}.env.${name} must be a string template`);
      const unknown = templateNames(value).find((t) => t !== "host" && !ports.includes(t));
      if (unknown !== undefined) throw new UsageError(`${at}.env.${name}: unknown template name {${unknown}} (host or one of ${ports.join(", ")})`);
      env[name] = value;
    }
  }
  let maxPathBytes: number | null = null;
  if (o.maxPathBytes !== undefined) {
    if (typeof o.maxPathBytes !== "number" || !Number.isInteger(o.maxPathBytes) || o.maxPathBytes <= 0) throw new UsageError(`${at}.maxPathBytes must be a positive integer`);
    maxPathBytes = o.maxPathBytes;
  }
  return { ports, env, maxPathBytes };
}

/** Parse and check the whole `demo_env_by_repo` value; a bad shape is a named UsageError. Pure. */
export function parseDemoEnvSetting(raw: string): Record<string, DemoEnvSpec> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim() || "{}");
  } catch {
    throw new UsageError("demo_env_by_repo must be a JSON object of repo -> {ports, env, maxPathBytes}");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new UsageError("demo_env_by_repo must be a JSON object of repo -> {ports, env, maxPathBytes}");
  return Object.fromEntries(Object.entries(parsed).map(([repo, v]) => [repo, specOf(repo, v)]));
}

/** The spec for `repo` (a path or a slug; its last segment is the key). A repo not in the map leases PORT only. */
export function demoEnvFor(raw: string, repo: string): DemoEnvSpec {
  return parseDemoEnvSetting(raw)[basename(repo)] ?? DEFAULT_SPEC;
}

/** The before copy's worktree and branch, beside the after copy's. Pure. */
/** The copies a demo row has: the after copy always, the before copy when it has a before commit. Pure. */
export function demoCopies(row: { ticket_ref: string; worktree: string; demo_before_sha?: string | null | undefined }): Array<{ side: DemoSide; path: string; holder: string }> {
  const out: Array<{ side: DemoSide; path: string; holder: string }> = [{ side: "after", path: row.worktree, holder: demoHolder(row.ticket_ref, "after") }];
  if (row.demo_before_sha) out.push({ side: "before", path: beforeWorktreeOf(row.worktree), holder: demoHolder(row.ticket_ref, "before") });
  return out;
}

/** Refuse a copy path longer than the repo allows, in bytes. Exit 1, before any row. */
export function refuseLongDemoPaths(paths: string[], maxPathBytes: number | null): void {
  if (maxPathBytes === null) return;
  for (const p of paths) {
    const n = Buffer.byteLength(p);
    if (n > maxPathBytes) throw new AppError(`not dispatched: the demo worktree path ${p} is ${n} bytes, over the limit of ${maxPathBytes} (demo_env_by_repo maxPathBytes). Nothing was queued`);
  }
}

/** The address the owner opens a copy at: the tailnet address, else the LAN address, else null. */
function demoHostOf(io: Pick<PortsIo, "tailscaleIp" | "route">): string | null {
  const ts = io.tailscaleIp();
  if (ts) return ts;
  const route = io.route();
  return route === null ? null : parseRouteSrc(route);
}

/** A value as a single-quoted shell word. Pure. */
function singleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** The env file a copy gets. Pure. */
export function renderDemoEnv(side: DemoSide, spec: DemoEnvSpec, ports: Record<string, number>, host: string | null): string {
  const lines = [`OB_DEMO_SIDE=${side}`];
  for (const name of spec.ports) lines.push(`${name}=${ports[name]}`);
  if (host) lines.push(`OB_DEMO_HOST=${host}`);
  for (const [name, template] of Object.entries(spec.env)) {
    const value = template.replace(/\{([^{}]*)\}/g, (_, key: string) => (key === "host" ? (host ?? "") : String(ports[key] ?? "")));
    lines.push(`${name}=${singleQuote(value)}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Read NAME=value lines from a copy's env file; an empty map when there is none. */
function readDemoEnv(path: string): Record<string, string> {
  const file = join(path, DEMO_ENV_FILE);
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

/** The port each live lease of `holder` names, lowest first. Pure. */
function heldPorts(leases: LeaseStatusRow[], holder: string): number[] {
  return leases
    .filter((l) => l.holder === holder && !l.expired)
    .map((l) => /^port:(\d+)$/.exec(l.resource)?.[1])
    .filter((p): p is string => p !== undefined)
    .map(Number)
    .sort((a, b) => a - b);
}

/** The lease halves a demo needs: read, take and give back. */
export type DemoPortsIo = Pick<PortsIo, "leases" | "acquire" | "release" | "ss" | "route" | "tailscaleIp"> & {
  /** The store path gives back all of one holder's leases at once; the API path releases each port it lists. */
  releaseHolder?(holder: string): Promise<string[]>;
};

/** Give back every port `holder` holds. The same code serves demo-done and the rollback of a failed claim. */
export async function releaseDemoLeases(io: Pick<DemoPortsIo, "leases" | "release" | "releaseHolder">, holders: string[]): Promise<string[]> {
  const released: string[] = [];
  if (io.releaseHolder) {
    for (const holder of holders) for (const resource of await io.releaseHolder(holder)) released.push(`${resource} (${holder})`);
    return released;
  }
  const leases = await io.leases();
  for (const holder of holders) {
    for (const port of heldPorts(leases, holder)) {
      await io.release(`port:${port}`, holder);
      released.push(`port:${port} (${holder})`);
    }
  }
  return released;
}

/** Who holds or listens on the range, for the refusal when a claim runs out. */
async function rangeHolders(io: DemoPortsIo): Promise<string> {
  let leases: LeaseStatusRow[] | null = null;
  try {
    leases = await io.leases();
  } catch {
    leases = null;
  }
  const ss = io.ss();
  const rows = mergePorts({ leases, listeners: ss === null ? null : parseSs(ss), lanIp: null }).filter((r) => r.state !== "free");
  const names = rows.map((r) => `${r.port} ${r.holder ?? r.listeners.map((l) => l.process ?? "listening").join("+")}`);
  return names.length ? names.join(", ") : "none could be read";
}

/** What one copy got. */
export interface DemoCopy {
  side: DemoSide;
  path: string;
  holder: string;
  ports: Record<string, number>;
  host: string | null;
}

/** Add the env file to the repo's own exclude list once, so it never shows as an untracked file. */
function excludeDemoEnv(sh: DemoSh, worktree: string): void {
  const r = sh(["git", "-C", worktree, "rev-parse", "--git-common-dir"]);
  const dir = r.ok ? (r.out ?? "").trim() : "";
  if (!dir) return;
  const info = join(isAbsolute(dir) ? dir : join(worktree, dir), "info");
  const exclude = join(info, "exclude");
  const text = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (text.split("\n").some((l) => l.trim() === DEMO_ENV_FILE)) return;
  mkdirSync(info, { recursive: true });
  appendFileSync(exclude, `${text && !text.endsWith("\n") ? "\n" : ""}${DEMO_ENV_FILE}\n`);
}

/** The refusal when a queued demo has another before commit than the one a dispatch names. */
export function queuedBeforeRefusal(ref: string, id: number, queued: string | null, before: string): AppError {
  return new AppError(`demo ${ref}: spinoff #${id} is queued with before ${queued?.slice(0, 12) ?? "none"}, not ${before.slice(0, 12)}; drop --before to launch it, or end it with ob spinoff demo-done ${ref}`);
}

/**
 * Lease each copy's ports and write its env file. A re-launch keeps the ports a holder already has (by the
 * name its env file gave each one) and claims only the missing names. When the range runs out, every port this
 * run took is given back and the refusal names who holds the range.
 */
export async function prepareDemoCopies(
  row: { ticket_ref: string; worktree: string; demo_before_sha?: string | null | undefined },
  spec: DemoEnvSpec,
  io: DemoPortsIo,
  sh: DemoSh,
): Promise<DemoCopy[]> {
  refuseLongDemoPaths(demoCopies(row).map((c) => c.path), spec.maxPathBytes); // a queued row is checked again here
  const host = demoHostOf(io);
  const taken: Array<{ resource: string; holder: string }> = [];
  const copies: DemoCopy[] = [];
  try {
    for (const c of demoCopies(row)) {
      const leases = await io.leases();
      const held = heldPorts(leases, c.holder);
      const old = readDemoEnv(c.path);
      const ports: Record<string, number> = {};
      for (const name of spec.ports) {
        const was = Number(old[name]);
        if (held.includes(was)) ports[name] = was;
      }
      const spare = held.filter((p) => !Object.values(ports).includes(p));
      for (const name of spec.ports) if (ports[name] === undefined && spare.length) ports[name] = spare.shift()!;
      for (const [name, port] of Object.entries(ports)) {
        // Refresh the week; a port lost since the read is claimed afresh below.
        if (!(await io.acquire(`port:${port}`, c.holder, DEMO_LEASE_TTL_S)).ok) delete ports[name];
      }
      for (const name of spec.ports) {
        if (ports[name] !== undefined) continue;
        let got: { port: number };
        try {
          got = await claimNext(io as PortsIo, { holder: c.holder, ttlS: DEMO_LEASE_TTL_S });
        } catch (e) {
          throw new AppError(`demo ${row.ticket_ref}: too few free ports for the ${c.side} copy (${spec.ports.join(", ")}): ${(e as Error).message}. Held now: ${await rangeHolders(io)}`);
        }
        taken.push({ resource: `port:${got.port}`, holder: c.holder });
        ports[name] = got.port;
      }
      copies.push({ ...c, ports, host });
    }
    for (const c of copies) {
      writeFileSync(join(c.path, DEMO_ENV_FILE), renderDemoEnv(c.side, spec, c.ports, host));
      excludeDemoEnv(sh, c.path);
    }
  } catch (e) {
    for (const t of taken) await io.release(t.resource, t.holder);
    throw e;
  }
  return copies;
}

/** The show lines for each copy: its ports and, when the host is known, its URL. */
export function demoShowLines(row: { ticket_ref: string; worktree: string; demo_before_sha?: string | null | undefined }, leases: LeaseStatusRow[]): string[] {
  const lines: string[] = [];
  for (const c of demoCopies(row)) {
    const written = readDemoEnv(c.path);
    const host = written["OB_DEMO_HOST"] || null;
    const held = heldPorts(leases, c.holder);
    if (held.length === 0) {
      lines.push(`demo ${c.side}:  no ports held (${c.holder})`);
      continue;
    }
    const named = Object.entries(written).filter(([k, v]) => k !== "OB_DEMO_SIDE" && held.includes(Number(v)));
    const label = (p: number): string => named.find(([, v]) => Number(v) === p)?.[0] ?? "port";
    lines.push(`demo ${c.side}:  ${held.map((p) => `${label(p)}=${p}${host ? ` http://${host}:${p}` : ""}`).join("  ")}`);
  }
  return lines;
}

/**
 * The before half of a demo dispatch: resolve `--before` in `repoPath` (exit 1 when git does not know it), refuse
 * one equal to the after commit (exit 2), and refuse an old before copy at another commit. A queued row keeps its
 * own before commit; a dispatch that names another one is refused with both. Returns the full sha, or null.
 */
export function pinDemoBefore(
  sh: DemoSh,
  input: { ref: string; repoPath: string; branch: string; worktree: string; before: string | undefined; after: string; live: { id: number; status: string; demo_before_sha?: string | null | undefined } | null | undefined },
): string | null {
  const queued = input.live?.status === "pending" ? input.live.demo_before_sha ?? null : null;
  if (input.before === undefined) return queued;
  const before = resolveDemoSha(sh, input.repoPath, input.before);
  if (before === input.after) throw new UsageError(`--before ${input.before} is the after commit ${input.after.slice(0, 12)}; a demo's two copies need two commits`);
  if (input.live?.status === "pending" && queued !== before) throw queuedBeforeRefusal(input.ref, input.live.id, queued, before);
  refuseStaleDemoWorktree(sh, input.repoPath, beforeWorktreeOf(input.worktree), beforeBranchOf(input.branch), before);
  return before;
}
