import { closeSync, openSync, readSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { constants } from "node:os";

type Read = (path: string) => string | undefined;
type Inputs = { now(): number; read: Read; write(line: string): number };
type Result = { exitCode: number | null; signalCode?: string | number | null };
export type DeploymentCase = "refusal" | "second-record";

// Proc files can report size zero and mountinfo can span many short reads.
function boundedRead(path: string) {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.allocUnsafe(path === "/proc/self/mountinfo" ? 65536 : 8192);
    let n = 0;
    for (let i = 0; i < 32 && n < buffer.length; i++) {
      const count = readSync(fd, buffer, n, buffer.length - n, null);
      if (!count) return buffer.toString("utf8", 0, n);
      n += count;
    }
    return undefined;
  } finally {
    closeSync(fd);
  }
}

function uint(value?: string) {
  if (value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))) return Number(value);
}

function affinity(status?: string) {
  const list = status?.match(/^Cpus_allowed_list:[ \t]*(\S+)$/m)?.[1];
  if (!list) return;
  let count = 0, previous = -1;
  for (const range of list.split(",")) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(range);
    const lo = uint(match?.[1]), hi = uint(match?.[2] ?? match?.[1]);
    if (lo === undefined || hi === undefined || lo <= previous || hi < lo || hi > 1048575) return;
    previous = hi;
    count += hi - lo + 1;
  }
  return count;
}

function group(read: Read) {
  const member = read("/proc/self/cgroup")?.match(/^0::(\/.*)$/m)?.[1];
  const valid = (s: string) => /^\/(?:[^/\\\s]+(?:\/[^/\\\s]+)*)?$/.test(s) && !/\/(?:\.|\.\.)(?:\/|$)/.test(s);
  if (!member || !valid(member)) return;
  for (const row of read("/proc/self/mountinfo")?.split("\n") ?? []) {
    if (!row.includes(" - cgroup2 ")) continue;
    const [id, , , root, mount] = row.split(" ");
    if (!root || !mount || !valid(root) || !valid(mount) || uint(id) === undefined) continue;
    if (root !== "/" && member !== root && !member.startsWith(root + "/")) continue;
    return { dir: join(mount, member.slice(root.length)), mount, root, key: [id, root, mount, member].join(" ") };
  }
}

function capacity(read: Read, scope: ReturnType<typeof group>) {
  if (!scope) return "?:partial";
  let dir = scope.dir, complete = scope.root === "/", best = Infinity, limit = "?";
  // The unified hierarchy root has no cpu.max. A subtree mount hides its parents.
  for (let depth = 0; depth < 12; depth++) {
    const raw = read(dir + "/cpu.max");
    const match = /^(max|\d+) (\d+)$/.exec(raw?.trim() ?? "");
    const quota = uint(match?.[1]), period = uint(match?.[2]);
    if (period && quota && quota / period < best) {
      best = quota / period;
      limit = quota + "/" + period + "=" + best.toFixed(3);
    } else if (period && match?.[1] === "max") {
      if (limit === "?") limit = "max/" + period;
    } else if (!period || !quota) {
      if (!(dir === scope.mount && scope.root === "/" && raw === undefined)) complete = false;
    }
    if (dir === scope.mount) return limit + (complete && limit !== "?" ? ":visible" : ":partial");
    dir = dirname(dir);
  }
  return limit + ":partial";
}

function sample(source: Read) {
  const read: Read = path => {
    try { return source(path); } catch { return undefined; }
  };
  const scope = group(read);
  function pressure(resource: string) {
    const local = scope && read(scope.dir + "/" + resource + ".pressure");
    const data = local ?? read("/proc/pressure/" + resource);
    const total = uint(data?.match(/^some (?:avg(?:10|60|300)=\d+\.\d+ )*total=(\d+)$/m)?.[1]);
    return { total, source: total === undefined ? "?" : local === undefined ? "host" : "cg" };
  }
  return {
    key: scope?.key, cpus: affinity(read("/proc/self/status")), quota: capacity(read, scope),
    cpu: pressure("cpu"), io: pressure("io"),
    throttle: scope && uint(read(scope.dir + "/cpu.stat")?.match(/^throttled_usec (\d+)$/m)?.[1]),
  };
}

type Sample = ReturnType<typeof sample> & { at: number };
function number(n?: number) {
  return n !== undefined && Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n), Number.MAX_SAFE_INTEGER) : "?";
}

// PSI fields are scope:some-total-us:delta-us:wall-fraction. Windows span consecutive samples.
function context(current: Sample, previous?: Sample) {
  const prior = previous?.key === current.key ? previous : undefined;
  const us = prior && Math.round((current.at - prior.at) * 1000);
  function delta(end?: number, start?: number) {
    if (us && us > 0 && end !== undefined && start !== undefined && end >= start) return end - start;
  }
  function psi(name: "cpu" | "io") {
    const { source, total } = current[name];
    const d = delta(total, prior?.[name].source === source ? prior[name].total : undefined);
    const fraction = d !== undefined && us ? (d / us).toFixed(4) : "?";
    return source + ":" + number(total) + ":" + number(d) + ":" + fraction;
  }
  return ` win_us=${number(us)} cpu=${psi("cpu")} io=${psi("io")} thr_us=${number(delta(current.throttle, prior?.throttle))}`
    + ` aff=${number(current.cpus)} quota=${current.quota}`;
}

const modes = ["pin", "backup", "migration", "build", "restart", "second-record"];
const system: Inputs = { now: () => performance.now(), read: boundedRead, write: line => writeSync(2, line) };

export function observeDeployment(selected?: DeploymentCase, inputs = system, env: Record<string, string | undefined> = process.env, platform = process.platform) {
  if ((selected !== "refusal" && selected !== "second-record") || platform !== "linux"
    || env.GITHUB_ACTIONS !== "true" || env.GITHUB_REPOSITORY !== "slashsuite/omnislash"
    || env.MOON_TARGET !== "cli-core:test-main" || env.MOON_PROJECT_ID !== "cli-core" || env.MOON_TASK_ID !== "test-main") return;

  function time() {
    try { return inputs.now(); } catch { return NaN; }
  }
  const start = time();
  let previous: Sample | undefined;
  let mode = "-", ordinal = 0, attempts = 0;
  function emit(phase: string, pressure = false, limit = 60, began?: number, result?: Result) {
    if (attempts >= limit) return;
    attempts++;
    try {
      const at = time();
      let line = `deploy ${selected} ${mode} ${phase} #${ordinal} ms=${number(at - start)}`;
      if (began !== undefined) line += " call_ms=" + number(at - began);
      if (result) {
        const code = result.signalCode;
        const signal = typeof code === "number"
          ? Object.entries(constants.signals).find(([, value]) => value === code)?.[0] : code;
        const known = typeof signal === "string" && Object.hasOwn(constants.signals, signal);
        line += ` exit=${result.exitCode === null ? "null" : number(result.exitCode)} sig=${known ? signal : "?"}`;
      }
      if (pressure) {
        const current = { ...sample(inputs.read), at };
        const detail = context(current, previous);
        previous = current;
        line += line.length + detail.length < 320 ? detail : " win_us=? cpu=? io=? thr_us=? aff=? quota=?:partial";
      }
      inputs.write(line + "\n");
    } catch { /* A lost sample or short write never changes the test or triggers a retry. */ }
  }
  emit("setup", true);
  return {
    copy() { emit("copy"); },
    ready() { emit("ready", true); },
    enter(value: string) { mode = modes.includes(value) ? value : "?"; emit("mode"); },
    assertions() { emit("assert"); },
    cleanup() { emit("cleanup", false, 64); },
    removed() { emit("removed", false, 64); },
    spawn<T extends Result>(shell: boolean, run: () => T): T {
      ordinal = Math.min(ordinal + 1, 999);
      const phase = shell ? "shell" : mode !== "-" ? "head" : ordinal === 1 ? "install" : "git";
      emit(phase + ".start", shell);
      const began = time();
      let result: T;
      try { result = run(); } catch (error) {
        emit(phase + ".throw", shell, 62, began);
        throw error;
      }
      emit(phase + ".end", shell, 62, began, result);
      return result;
    },
  };
}
