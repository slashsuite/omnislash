import { expect, test } from "bun:test";
import { freshDbPath, runCli } from "./helpers.ts";

test("an abandoned CLI call finishes inside the next call without taking over its output", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const api = { base: "https://ob.invalid", token: "test" };
  const first = runCli(freshDbPath(), ["show", "APP-12"], {
    api: { ...api, transport: async () => {
      started.resolve();
      await release.promise;
      console.log("late output");
      return { status: 400, body: JSON.stringify({ error: "invalid_request", message: "late failure" }) };
    } },
  });
  await started.promise;
  // The first caller stopped waiting. Finish it while the next capture is installed.
  const second = await runCli(freshDbPath(), ["show", "APP-13"], {
    api: { ...api, transport: async () => {
      release.resolve();
      await first;
      console.log("next output");
      return { status: 400, body: JSON.stringify({ error: "invalid_request", message: "next failure" }) };
    } },
  });
  expect(second.out).toBe("next output\n");
  expect(second.err).toContain("next failure");
  expect(second.err).not.toContain("late failure");
  expect((await first).out).toBe("late output\n");
  expect((await first).err).toContain("late failure");
});
