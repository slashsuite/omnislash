// The worklist keeps work items and drops the types that are never picked up as work. `ob next` is checked
// through the real command against a temp SQLite file; the Queue page's rows have their own test in dashboard-kit.
import { describe, expect, test } from "bun:test";
import { openDb } from "../../../apps/cli/src/db.ts";
import { createItem } from "../../../apps/cli/src/items.ts";
import { freshDbPath, runCli, addProject } from "../../../apps/cli/test/helpers.ts";

async function ok(db: string, args: string[]): Promise<string> {
  const r = await runCli(db, args);
  if (r.code !== 0) throw new Error(`ob ${args.join(" ")} exited ${r.code}: ${r.err}${r.out}`);
  return r.out;
}

describe("ob next keeps work items only", () => {
  test("a task and a linear_ref are listed; a learning, a job application, a roadmap and a draft decision are not", async () => {
    const path = freshDbPath();
    await addProject((a) => ok(path, a), "alpha", "--kind", "side");
    const db = openDb(path);
    for (const [type, title] of [
      ["task", "a task"],
      ["linear_ref", "a linear ref"],
      ["learning", "a learning"],
      ["hunt_application", "a job application"],
      ["roadmap", "a roadmap"],
      ["decision", "a draft decision"],
    ] as const) {
      await createItem(db, { type, title, projectId: "alpha" });
    }
    db.close();

    const next = JSON.parse(await ok(path, ["next", "--json"])) as Array<{ title: string }>;
    expect(next.map((i) => i.title).sort()).toEqual(["a linear ref", "a task"]);
    const scoped = JSON.parse(await ok(path, ["next", "--project", "alpha", "--json"])) as Array<{ title: string }>;
    expect(scoped.map((i) => i.title).sort()).toEqual(["a linear ref", "a task"]);
  });
});
