import { expect, spyOn, test } from "bun:test";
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
