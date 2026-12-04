// --model refusals: the split client checks the named model before the server queues anything, and a
// refusal of a model the dispatch named says what is wrong with that model and points at the flag.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { installFakeT3 } from "../../../apps/cli/test/fake-t3.ts";
import { createItem } from "../../../apps/cli/src/items.ts";
import { asStore } from "../../../apps/cli/src/db/store.ts";
import type { Ctx } from "../../../apps/cli/src/ctx.ts";
import type { T3Capabilities, T3Project } from "../../../apps/cli/src/t3/client.ts";
import { modelSelectionFor, resolveModelAndEffort, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import { __setSh, cmdSpinoff } from "../src/commands/spinoff.ts";
import { __setFlakeBoxPresent } from "../src/spinoff-flake.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});

const PROJECT: T3Project = { id: "p", title: "omnislash", workspaceRoot: "/r/omnislash", defaultModelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" }, deletedAt: null };

function caps(constraints: string[]): T3Capabilities {
  return {
    runtimeMode: "full-access",
    providers: [{ providerInstanceId: "claudeAgent", displayName: "Claude", models: [{ id: "claude-opus-5-5" }, { id: "claude-haiku-5-5" }], constraints }],
  };
}

const seamOver = (c: T3Capabilities) => ({ capabilities: async () => c }) as unknown as T3Seam;
const BAND = [{ from: 1, to: 10, model: "claude-opus-5-5" }];

describe("a --model refusal names the model and points at the flag", () => {
  test("a model the catalog does not list is named plainly, with --model as what named it", () => {
    const r = modelSelectionFor(PROJECT, caps([]), "claude-nope-1", "--model");
    expect(r.error).toBe("T3's catalog does not list model 'claude-nope-1' on provider 'claudeAgent' (named by --model)");
    expect(modelSelectionFor(PROJECT, caps([]), "claude-nope-1").error).toBe("T3's catalog does not list model 'claude-nope-1' on provider 'claudeAgent'");
  });

  test("a bare --model on a provider T3 reports unusable gets a --model remedy, not the project's default model", async () => {
    const out = await resolveModelAndEffort(seamOver(caps(["not signed in"])), PROJECT, 5, [{ from: 1, to: 10, model: "claude-haiku-5-5" }], undefined, "claude-haiku-5-5");
    if (!("refusal" in out)) throw new Error("expected a refusal");
    expect(out.refusal.reason).toContain("T3 reports provider 'claudeAgent' unusable: not signed in");
    expect(out.refusal.remedy).toContain("re-dispatch with a --model on a provider T3 can use");
    expect(out.refusal.remedy).not.toContain("default model in T3 Code");
  });

  test("the same unusable provider without --model still points at the project's default model", async () => {
    const out = await resolveModelAndEffort(seamOver(caps(["not signed in"])), PROJECT, 5, BAND, undefined);
    if (!("refusal" in out)) throw new Error("expected a refusal");
    expect(out.refusal.remedy).toContain("default model in T3 Code");
  });
});

describe("a split client's --model dispatch", () => {
  test("a model T3 does not list is refused here, and nothing crosses the wire", async () => {
    cleanup.push(__setSh(() => ({ ok: true, err: "", out: "" })));
    cleanup.push(__setFlakeBoxPresent(() => true));
    const db = freshDb();
    const repo = join(mkdtempSync(join(tmpdir(), "ob-model-split-")), "acme");
    mkdirSync(join(repo, ".git"), { recursive: true });
    cleanup.push(() => rmSync(join(repo, ".."), { recursive: true, force: true }));
    const ref = await createItem(db, { type: "task", title: "A ticket", body: "## Done when\n- a test" });
    const t3 = installFakeT3([repo]);
    cleanup.push(t3.restore);
    const sent: string[][] = [];
    const ctx = {
      db,
      store: asStore(db),
      dbPath: ":memory:",
      mode: "json",
      flags: { repo, branch: "build-a", worktree: `${repo}.build-a`, brief: "do it", "no-check": "a test", model: "claude-nope-1" },
      args: [ref],
      remote: { write: (argv: string[]) => (sent.push(argv), { ok: true, stdout: "{}" }) },
    } as unknown as Ctx;
    await expect(cmdSpinoff(ctx)).rejects.toThrow(/does not list model 'claude-nope-1'.*Nothing was queued/);
    expect(sent).toEqual([]);
    expect(t3.launches).toHaveLength(0);
  });
});
