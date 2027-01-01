import { expect, test } from "bun:test";
import { observeDeployment } from "./deploy-observation.ts";

const hosted = {
  GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "slashsuite/omnislash",
  MOON_TARGET: "cli-core:test-main", MOON_PROJECT_ID: "cli-core", MOON_TASK_ID: "test-main",
};
const secret = "private\n☃";
function fixture() {
  let clock = 0;
  const lines: string[] = [];
  const files: Record<string, string> = {
    "/proc/self/cgroup": "0::/parent/team/job",
    "/proc/self/mountinfo": "4 1 0:3 /parent /cg rw - cgroup2 cgroup rw",
    "/proc/self/status": "Cpus_allowed_list:\t0,3-5",
    "/cg/cpu.max": "max 100000", "/cg/team/cpu.max": "150000 100000", "/cg/team/job/cpu.max": "200000 100000",
    "/cg/team/job/cpu.stat": "throttled_usec 100",
    "/cg/team/job/cpu.pressure": "some avg10=0.00 avg60=0.00 avg300=0.00 total=123",
    "/proc/pressure/io": "some total=456",
  };
  const inputs = {
    now: () => clock, read: (path: string) => files[path],
    write(line: string) { lines.push(line); return line.length; },
  };
  return { inputs, files, lines, advance(ms: number) { clock += ms; } };
}

test("only explicit selections on the hosted project and task touch the recorder", () => {
  const { inputs, lines } = fixture();
  let touches = 0;
  inputs.now = () => ++touches;
  inputs.read = () => String(++touches);
  for (const key of Object.keys(hosted)) {
    for (const value of [undefined, secret]) {
      expect(observeDeployment("refusal", inputs, { ...hosted, [key]: value }, "linux")).toBeUndefined();
    }
  }
  expect(observeDeployment("refusal", inputs, hosted, "darwin")).toBeUndefined();
  expect(observeDeployment(undefined, inputs, hosted, "linux")).toBeUndefined();
  expect(touches).toBe(0);
  expect(lines).toBeEmpty();
});

test("pre-block baselines and consecutive wall windows distinguish host, group, reset and movement", () => {
  const { inputs, lines, files, advance } = fixture();
  const recorder = observeDeployment("second-record", inputs, hosted, "linux")!;
  expect(lines[0]).toContain("cpu=cg:123:?:? io=host:456:?:? thr_us=? aff=4 quota=150000/100000=1.500:partial");
  recorder.enter("second-record");
  const result = recorder.spawn(true, () => {
    expect(lines.at(-1)).toContain("shell.start");
    advance(10);
    files["/cg/team/job/cpu.pressure"] = "some total=5123";
    files["/cg/team/job/cpu.stat"] = "throttled_usec 111";
    files["/proc/pressure/io"] = "some total=1456";
    return { exitCode: null, signalCode: 15 };
  });
  expect(result.exitCode).toBeNull();
  expect(lines.at(-1)).toContain("ms=10 call_ms=10 exit=null sig=SIGTERM win_us=10000 cpu=cg:5123:5000:0.5000 io=host:1456:1000:0.1000 thr_us=11");
  advance(1);
  files["/cg/team/job/cpu.pressure"] = "some total=1";
  files["/cg/team/job/cpu.stat"] = "throttled_usec 2";
  files["/cg/team/job/io.pressure"] = "some total=9999";
  recorder.ready();
  expect(lines.at(-1)).toContain("cpu=cg:1:?:? io=cg:9999:?:? thr_us=?");
  advance(1);
  files["/proc/self/cgroup"] = "0::/parent/team";
  files["/cg/team/cpu.pressure"] = "some total=999";
  recorder.ready();
  expect(lines.at(-1)).toContain("win_us=? cpu=cg:999:?:?");
});

test("missing or malformed sources stay unknown and ancestor work is bounded", () => {
  const { inputs, files, lines } = fixture();
  files["/proc/self/status"] = "Cpus_allowed_list: 2-1";
  files["/proc/self/cgroup"] = "0::/parent/../escape";
  files["/proc/pressure/cpu"] = "some avg10=0.00 avg10=9.99 total=123";
  files["/proc/pressure/io"] = "some total=1oops";
  const recorder = observeDeployment("refusal", inputs, hosted, "linux")!;
  expect(lines[0]).toContain("cpu=?:?:?:? io=?:?:?:? thr_us=? aff=? quota=?:partial");
  files["/proc/self/cgroup"] = "0::/parent";
  recorder.ready();
  expect(lines.at(-1)).toContain("quota=max/100000:partial");
  files["/proc/self/cgroup"] += "/x".repeat(100);
  let reads = 0;
  inputs.read = path => {
    if (path.endsWith("/cpu.max")) { reads++; return "7 0"; }
    if (path.endsWith("pressure")) throw Error(secret);
    return files[path];
  };
  recorder.ready();
  expect(reads).toBe(12);
  expect(lines.at(-1)).toContain("quota=?:partial");
});

test("return and throw identity survive hostile data and write failures", () => {
  const { inputs, lines } = fixture();
  const recorder = observeDeployment("second-record", inputs, hosted, "linux")!;
  recorder.enter(secret);
  for (const exitCode of [0, 1, 3, null]) {
    const result = { exitCode, signalCode: secret, stdout: secret, stderr: secret };
    expect(recorder.spawn(true, () => result)).toBe(result);
    expect(lines.at(-1)).toContain(`exit=${exitCode} sig=?`);
  }
  const error = Error(secret);
  expect(() => recorder.spawn(true, () => { throw error; })).toThrow(error);
  expect(lines.at(-1)).toContain("shell.throw");
  expect(lines.at(-1)).not.toContain("exit=");
  expect(lines.join("")).not.toContain("private");
  let attempts = 0;
  inputs.write = () => { if (++attempts % 2) throw error; return 1; };
  for (let i = 0; i < 100; i++) recorder.copy();
  expect(attempts + lines.length).toBe(60);
  expect(recorder.spawn(false, () => ({ exitCode: 0 })).exitCode).toBe(0);
  try { recorder.spawn(true, () => { throw error; }); } catch (caught) { expect(caught).toBe(error); }
  recorder.cleanup();
  recorder.removed();
  expect(attempts + lines.length).toBe(64);
});

test("full sequences fit including pressure, with independent limits and cleanup slots", () => {
  const { inputs, lines, files, advance } = fixture();
  const large = Number.MAX_SAFE_INTEGER;
  function counters(value: number) {
    files["/cg/team/job/cpu.pressure"] = files["/proc/pressure/io"] = "some total=" + value;
    files["/cg/team/job/cpu.stat"] = "throttled_usec " + value;
  }
  for (const selected of ["refusal", "second-record"] as const) {
    if (selected === "second-record") {
      files["/proc/self/status"] = "Cpus_allowed_list: 0-1048575";
      files["/cg/team/cpu.max"] = "9007199254740991 9007199254740990";
    }
    const recorder = observeDeployment(selected, inputs, hosted, "linux")!;
    recorder.copy();
    for (let i = 0; i < 8; i++) recorder.spawn(false, () => ({ exitCode: 0 }));
    recorder.ready();
    for (const mode of selected === "refusal" ? ["pin", "backup", "migration", "build", "restart"] : [selected]) {
      counters(0);
      recorder.enter(mode);
      recorder.spawn(true, () => { advance(2 ** 53); counters(large); return { exitCode: null, signalCode: "SIGTERM" }; });
      const end = lines.at(-1)!;
      expect(end).toContain("shell.end");
      expect(end).toContain(`call_ms=${large} exit=null sig=SIGTERM`);
      if (selected === "second-record") {
        expect(end).toEndWith(" win_us=? cpu=? io=? thr_us=? aff=? quota=?:partial\n");
      } else {
        expect(end).toContain(`cpu=cg:${large}:${large}:0.0010 io=host:${large}:${large}:0.0010 thr_us=${large}`);
      }
      recorder.spawn(false, () => ({ exitCode: 0 }));
      recorder.assertions();
    }
    recorder.cleanup();
    recorder.removed();
    const rows = lines.filter(line => line.startsWith("deploy " + selected + " "));
    expect(rows).toHaveLength(selected === "refusal" ? 51 : 27);
    expect(rows.at(-1)).toContain("removed");
    for (const line of rows) {
      expect(line).toMatch(/^[ -~]+\n$/);
      expect(line.length).toBeLessThanOrEqual(320);
      if (line.includes("shell.")) expect(line).toMatch(/win_us=.* cpu=.* io=.* thr_us=.* aff=.* quota=/);
    }
  }
});
