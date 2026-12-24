import { expect, spyOn, test } from "bun:test";
import * as stores from "../provided-store.ts";
import { cliSignIn } from "../cli-sign-in.ts";

test("refused form posts explain recovery and log only the failed check", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const base = "https://projects.example.test";
  try {
    for (const [origin, site, reason] of [
      ["https://other.example.test", "same-origin", "origin"],
      [base, "cross-site", "site"],
    ] as const) {
      const response = await cliSignIn(new Request(base + "/projects/cli-sign-in", {
        method: "POST", headers: { origin, "sec-fetch-site": site, cookie: "jasper_session=private" },
        body: "code=0123456789",
      }));
      expect(response.status).toBe(403);
      expect(await response.text()).toContain("Projects dashboard");
      expect(warn.mock.calls).toEqual([["Command line sign-in refused:", reason]]);
      warn.mockClear();
    }
  } finally {
    warn.mockRestore();
  }
});

test("a wrapped database error names the failed step without exposing request or error data", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const cause = Object.assign(new Error("private driver message"), { errno: "42501", code: "private" });
  const store = spyOn(stores, "providedStore").mockRejectedValue(new Error("private query", { cause }));
  try {
    const origin = "https://projects.example.test";
    const response = await cliSignIn(new Request(origin + "/projects/cli-sign-in", {
      method: "POST", headers: { origin, cookie: "jasper_session=private" }, body: "code=0123456789",
    }));
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("The dashboard could not complete your request. Check your terminal and try again.");
    expect(warn.mock.calls).toEqual([["Command line sign-in refused:", "server during store (permission denied)"]]);
  } finally {
    store.mockRestore();
    warn.mockRestore();
  }
});
