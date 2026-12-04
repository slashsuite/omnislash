import { expect, test } from "bun:test";
import { bootBind } from "../boot-bind.ts";

function collect(): { warn: (m: string) => void; lines: string[] } {
  const lines: string[] = [];
  return { warn: (m) => lines.push(m), lines };
}

test("a team server binds loopback in place of a LAN HOST, with a notice", async () => {
  const w = collect();
  expect(await bootBind({ asked: "0.0.0.0", readTeamServer: async () => "true", warn: w.warn })).toBe("127.0.0.1");
  expect(w.lines.join("\n")).toContain("team server");
});

test("a team server keeps a loopback HOST as asked", async () => {
  const w = collect();
  expect(await bootBind({ asked: "::1", readTeamServer: async () => "true", warn: w.warn })).toBe("::1");
  expect(w.lines).toEqual([]);
});

test("only the exact value true makes a team server", async () => {
  for (const value of ["", "false", "1", "TRUE", "yes", " true"]) {
    const w = collect();
    expect(await bootBind({ asked: "0.0.0.0", readTeamServer: async () => value, warn: w.warn })).toBe("0.0.0.0");
    expect(w.lines).toEqual([]);
  }
});

test("a store read that throws warns and binds loopback in place of a LAN host", async () => {
  const w = collect();
  const host = await bootBind({
    asked: "0.0.0.0",
    readTeamServer: async () => {
      throw new Error("database is locked");
    },
    warn: w.warn,
  });
  expect(host).toBe("127.0.0.1");
  expect(w.lines.join("\n")).toContain("could not read the team_server setting (database is locked)");
  expect(w.lines.join("\n")).toContain("in place of 0.0.0.0");
});

test("a store read that throws keeps a loopback host as asked", async () => {
  const w = collect();
  const host = await bootBind({
    asked: "::1",
    readTeamServer: async () => {
      throw new Error("database is locked");
    },
    warn: w.warn,
  });
  expect(host).toBe("::1");
  expect(w.lines.join("\n")).toContain("could not read the team_server setting");
});

test("a store read that never answers is given up on after the timeout, and binds loopback", async () => {
  const w = collect();
  const started = Date.now();
  const host = await bootBind({ asked: "0.0.0.0", readTeamServer: () => new Promise<string>(() => {}), timeoutMs: 50, warn: w.warn });
  expect(host).toBe("127.0.0.1");
  expect(Date.now() - started).toBeLessThan(2_000);
  expect(w.lines.join("\n")).toContain("no answer in 50ms");
});
