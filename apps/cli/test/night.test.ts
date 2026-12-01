import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UsageError } from "../src/errors.ts";
import { guardedCommand, nextUntil, nightLine, nightReadWarning, nightRefusal, nightTime, refuseAtNight, tickNightUntil } from "../src/night.ts";
import { nightLockPath } from "../src/role-deliver.ts";

// The good-night lock's pure half: the end time a start writes, the line readers print, and which commands it refuses.
// The wall-clock cases run in a fixed timezone so they mean the same on every machine.

// Set at load, not in a hook: some cases build their dates while the file is collected.
const savedTz = process.env.TZ;
process.env.TZ = "Europe/Amsterdam";
afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

/** A local wall time in the fixed zone. */
function local(y: number, mo: number, d: number, h: number, mi = 0): Date {
  return new Date(y, mo - 1, d, h, mi, 0, 0);
}

describe("nextUntil", () => {
  test("late in the evening, 07:00 is tomorrow morning", () => {
    const until = new Date(nextUntil("07:00", local(2026, 12, 1, 23, 30)));
    expect([until.getDate(), until.getHours(), until.getMinutes()]).toEqual([2, 7, 0]);
  });

  test("after midnight, 07:00 is this morning", () => {
    const until = new Date(nextUntil("07:00", local(2026, 12, 2, 2)));
    expect([until.getDate(), until.getHours(), until.getMinutes()]).toEqual([2, 7, 0]);
  });

  test("a time equal to now rolls to tomorrow", () => {
    const until = new Date(nextUntil("07:00", local(2026, 12, 2, 7)));
    expect([until.getDate(), until.getHours()]).toEqual([3, 7]);
  });

  test("it returns UTC ISO", () => {
    expect(nextUntil("07:00", local(2026, 12, 1, 23, 30))).toBe("2026-12-02T06:00:00.000Z");
  });

  test("a night over the spring DST change still ends at 07:00 local wall time", () => {
    // Europe/Amsterdam moves from +01:00 to +02:00 at 02:00 on Sunday 2026-03-29.
    const iso = nextUntil("07:00", local(2026, 3, 28, 23));
    const until = new Date(iso);
    expect([until.getDate(), until.getHours(), until.getMinutes()]).toEqual([29, 7, 0]);
    expect(iso).toBe("2026-03-29T05:00:00.000Z");
  });

  test("anything but a 24 hour HH:MM is a usage error", () => {
    for (const bad of ["7", "24:00", "07:60", "7:00", "", "07:00:00"]) {
      expect(() => nextUntil(bad, local(2026, 12, 1, 22)), bad).toThrow(UsageError);
    }
  });
});

describe("nightTime and nightLine", () => {
  test("an end today prints HH:MM", () => {
    const now = local(2026, 12, 2, 1);
    expect(nightLine({ until: local(2026, 12, 2, 7).toISOString() }, now)).toBe("Good night is on until 07:00. Go to sleep.");
  });

  test("an end on a later day prints the day too", () => {
    const now = local(2026, 12, 1, 23);
    expect(nightTime(local(2026, 12, 2, 7).toISOString(), now)).toBe("Wed 07:00");
  });
});

describe("which commands the lock refuses", () => {
  const lock = { until: local(2026, 12, 2, 7).toISOString() };
  const now = local(2026, 12, 2, 1);

  test("a failed read warns in one line, even when the error carries an API's route list", () => {
    const e = new Error("no route for GET /night\n  this API serves:\n    GET /api/ob/health");
    expect(nightReadWarning(e)).toBe("warning: could not read the good-night lock: no route for GET /night");
    expect(nightReadWarning("down")).toBe("warning: could not read the good-night lock: down");
  });

  test("close, deploy run, spinoff drain, spinoff queue <ref> and spinoff <ref> are refused by name", () => {
    const cases: Array<[string, string[], string]> = [
      ["close", ["OS-1"], "ob close"],
      ["deploy", ["run"], "ob deploy run"],
      ["spinoff", ["drain"], "ob spinoff drain"],
      ["spinoff", ["queue", "OS-1"], "ob spinoff queue"],
      ["spinoff", ["OS-1"], "ob spinoff"],
    ];
    for (const [command, args, words] of cases) {
      expect(guardedCommand(command, args), words).toBe(true);
      expect(nightRefusal(command, args, lock, now)).toBe(
        `${words} is off for the night. Good night is on until 07:00. Go to sleep, or end it with: ob night end --urgent "<why>"`,
      );
    }
  });

  test("reads, add, night, the handoff steps and the forms that are not a start are allowed", () => {
    const allowed: Array<[string, string[]]> = [
      ["add", ["a thought"]],
      ["deploy", ["status"]],
      ["deploy", []],
      ["deploy", ["--run"]],
      ["spinoff", ["list"]],
      ["spinoff", []],
      ["spinoff", ["queue"]],
      ["spinoff", ["handoff", "OS-1"]],
      ["night", ["end"]],
      ["status", []],
      ["next", []],
    ];
    for (const [command, args] of allowed) {
      expect(guardedCommand(command, args), `${command} ${args.join(" ")}`).toBe(false);
      expect(nightRefusal(command, args, lock, now)).toBeNull();
    }
  });

  test("no lock refuses nothing", () => {
    expect(nightRefusal("close", ["OS-1"], null, now)).toBeNull();
  });
});

describe("refuseAtNight", () => {
  const until = local(2026, 12, 2, 7).toISOString();
  const now = () => local(2026, 12, 2, 1);

  test("a guarded command under a lock throws the refusal", async () => {
    await expect(refuseAtNight("close", ["OS-1"], async () => until, () => {}, now)).rejects.toThrow("ob close is off for the night");
  });

  test("a command that is not guarded never reads the lock", async () => {
    let reads = 0;
    await refuseAtNight("add", ["x"], async () => {
      reads++;
      return until;
    }, () => {}, now);
    expect(reads).toBe(0);
  });

  test("a read that fails warns and lets the command run", async () => {
    const warnings: string[] = [];
    await refuseAtNight("close", ["OS-1"], async () => {
      throw new Error("connection refused");
    }, (l) => warnings.push(l), now);
    expect(warnings).toEqual(["warning: could not read the good-night lock: connection refused"]);
  });
});

describe("tickNightUntil", () => {
  let home = "";
  const now = local(2026, 12, 2, 1);
  const later = local(2026, 12, 2, 7).toISOString();
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "night-tick-"));
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const withFile = (body: string | null): string => {
    const dir = mkdtempSync(join(home, "h-"));
    if (body !== null) {
      mkdirSync(join(dir, ".cache"), { recursive: true });
      writeFileSync(nightLockPath(dir), `${body}\n`);
    }
    return dir;
  };

  test("a recorded row decides, a stale future file included", async () => {
    const dir = withFile(later);
    expect(await tickNightUntil(async () => ({ lock: null, recorded: true }), () => {}, now, dir)).toBeNull();
    expect(await tickNightUntil(async () => ({ lock: { user: "owner", until: later, started_at: "", started_host: "" }, recorded: true }), () => {}, now, withFile(null))).toBe(later);
  });

  test("with no row the file decides", async () => {
    expect(await tickNightUntil(async () => ({ lock: null, recorded: false }), () => {}, now, withFile(later))).toBe(later);
    expect(await tickNightUntil(async () => ({ lock: null, recorded: false }), () => {}, now, withFile(null))).toBeNull();
  });

  test("a failed shared read warns and the file decides", async () => {
    const warnings: string[] = [];
    const got = await tickNightUntil(async () => {
      throw new Error("502");
    }, (l) => warnings.push(l), now, withFile(later));
    expect(got).toBe(later);
    expect(warnings).toEqual(["warning: could not read the good-night lock: 502"]);
  });
});
