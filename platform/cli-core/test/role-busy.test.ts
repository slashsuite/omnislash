// Why a live role thread may not be disturbed: `busyReason` reads one thread header and its queue count. Pure.
import { describe, expect, test } from "bun:test";
import { busyReason } from "../../../apps/cli/src/role-busy.ts";

describe("busyReason", () => {
  test("an idle thread with an empty queue is free, and so is a completed one", () => {
    expect(busyReason({ status: "idle", pendingRequestCount: 0, activeRunId: null }, 0)).toBeNull();
    expect(busyReason({ status: "completed", activeRunId: null }, 0)).toBeNull();
  });

  for (const [what, over, queued, why] of [
    ["a run in flight", { status: "running", activeRunId: "r1" }, 0, "it has a run in flight (running)"],
    ["a pending request", { status: "idle", activeRunId: null, pendingRequestCount: 1 }, 0, "it has 1 pending request(s) waiting on the owner"],
    ["queued messages", { status: "idle", activeRunId: null }, 2, "it holds 2 queued message(s)"],
  ] as const) {
    test(`${what} is busy, with the reason`, () => {
      expect(busyReason(over, queued)).toBe(why);
    });
  }

  test("a queue that could not be read is busy", () => {
    expect(busyReason({ status: "idle", activeRunId: null }, null)).toContain("could not be read");
  });
});
