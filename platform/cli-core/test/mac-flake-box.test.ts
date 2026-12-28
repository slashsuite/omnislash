// mac-flake-box: neither its load nor the command under test outlives the box, whatever ends it. Runs the real
// script (bash and perl) on Linux and macOS. Processes are found only by markers this test owns: the box PID,
// which every load process and watcher carries as its last argument, and a random token in the command's argv.
// The box's own line and the command's watcher also carry the token, so the command is the token line that is
// neither of those.
import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Subprocess } from "bun";

const BOX = resolve(import.meta.dir, "../../../skills/ob-spinoff/mac-flake-box");

const spawned: Subprocess[] = [];
afterEach(() => {
  while (spawned.length) spawned.pop()!.kill("SIGKILL");
});

/** The argv of every process on the machine, one string each, never cut to the terminal width. */
async function processes(): Promise<string[]> {
  const ps = Bun.spawn(["ps", "-A", "-ww", "-o", "args="], { stdout: "pipe" });
  return (await new Response(ps.stdout).text()).split("\n");
}

/** Processes whose last argument is the box PID (the load, the watchers), the load among them, and the command. */
async function left(boxPid: number, token: string): Promise<{ marked: number; load: number; command: number }> {
  const all = await processes();
  const pidEnd = new RegExp(`\\s${boxPid}\\s*$`);
  const marked = all.filter((l) => pidEnd.test(l));
  return {
    marked: marked.length,
    load: marked.filter((l) => l.includes("alarm shift")).length,
    command: all.filter((l) => l.includes(token) && !l.includes(BOX) && !pidEnd.test(l)).length,
  };
}

async function until(check: () => Promise<boolean>, ms = 2000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await Bun.sleep(50);
  }
  return check();
}

/** Start a box running perl code (perl, so no shell can exec away the token in its argv) marked with a fresh token; resolves once the box printed its PID. */
async function start(command: string, extra: string[] = []) {
  const token = `mfb-${crypto.randomUUID()}`;
  const proc = Bun.spawn(["bash", BOX, "--load", "1", ...extra, "--", "perl", "-e", command, token], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  spawned.push(proc);
  const reader = proc.stdout.getReader();
  let out = "";
  while (!out.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    out += new TextDecoder().decode(value);
  }
  const m = /^mac-flake-box (\S+) pid (\d+)$/m.exec(out);
  expect(m).not.toBeNull();
  const boxPid = Number(m![2]);
  expect(boxPid).toBe(proc.pid);
  return { proc, token, boxPid };
}

const empty = (boxPid: number, token: string) => async () => {
  const l = await left(boxPid, token);
  return l.marked === 0 && l.command === 0;
};

describe("mac-flake-box", () => {
  test("a running box has its load and its command", async () => {
    const { proc, token, boxPid } = await start("sleep 30");
    expect(await until(async () => {
      const l = await left(boxPid, token);
      // one load process, the command's watcher, the stdin watcher; and exactly one command
      return l.load === 1 && l.marked === 3 && l.command === 1;
    })).toBe(true);
    proc.kill("SIGTERM");
    await proc.exited;
  });

  test("a normal end leaves no load process and no command process", async () => {
    const { proc, token, boxPid } = await start("select undef, undef, undef, 0.5");
    expect(await proc.exited).toBe(0);
    expect(await until(empty(boxPid, token))).toBe(true);
  });

  test("the exit status is the command's", async () => {
    const { proc, token, boxPid } = await start("select undef, undef, undef, 0.2; exit 7");
    expect(await proc.exited).toBe(7);
    expect(await until(empty(boxPid, token))).toBe(true);
  });

  test("SIGTERM to the box leaves nothing within 2 s", async () => {
    const { proc, token, boxPid } = await start("sleep 30");
    await Bun.sleep(300);
    proc.kill("SIGTERM");
    await proc.exited;
    expect(await until(empty(boxPid, token))).toBe(true);
  });

  test("SIGKILL to the box leaves no load process and no command process within 2 s", async () => {
    const { proc, token, boxPid } = await start("sleep 30");
    await Bun.sleep(300);
    proc.kill("SIGKILL");
    await proc.exited;
    expect(await until(empty(boxPid, token))).toBe(true);
  });

  test("SIGHUP to the box's whole process group leaves nothing within 2 s", async () => {
    const token = `mfb-${crypto.randomUUID()}`;
    const proc = Bun.spawn(["bash", BOX, "--load", "1", "--no-stdin-watch", "--", "perl", "-e", "sleep 30", token], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
    });
    spawned.push(proc);
    expect(await until(async () => (await left(proc.pid, token)).command === 1)).toBe(true);
    process.kill(-proc.pid, "SIGHUP");
    await proc.exited;
    expect(await until(empty(proc.pid, token))).toBe(true);
  });

  test("closing the box's stdin ends it and leaves nothing within 2 s", async () => {
    const { proc, token, boxPid } = await start("sleep 30");
    await Bun.sleep(300);
    void proc.stdin.end();
    expect(await Promise.race([proc.exited, Bun.sleep(2000).then(() => "running")])).toBe(129);
    expect(await until(empty(boxPid, token))).toBe(true);
  });

  test("--no-stdin-watch keeps it running after stdin closes", async () => {
    const { proc, token, boxPid } = await start("sleep 1", ["--no-stdin-watch"]);
    void proc.stdin.end();
    expect(await proc.exited).toBe(0);
    expect(await until(empty(boxPid, token))).toBe(true);
  });

  test("a SIGINT the command sends itself still ends it", async () => {
    const { proc, token, boxPid } = await start("kill INT => $$; sleep 5; exit 3");
    expect(await proc.exited).toBe(130);
    expect(await until(empty(boxPid, token))).toBe(true);
  });

  test("--load with no value is refused, not looped on", async () => {
    const proc = Bun.spawn(["bash", BOX, "--load"], { stdout: "pipe", stderr: "pipe" });
    expect(await Promise.race([proc.exited, Bun.sleep(2000).then(() => "running")])).toBe(2);
  });

  test("a load above half the CPUs is refused", async () => {
    const proc = Bun.spawn(["bash", BOX, "--load", "100000", "--", "true"], { stdout: "pipe", stderr: "pipe" });
    expect(await proc.exited).toBe(2);
    expect(await new Response(proc.stderr).text()).toContain("more than half");
  });
});
