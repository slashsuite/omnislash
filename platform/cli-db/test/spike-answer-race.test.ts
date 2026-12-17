import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { addTags, createItem, removeTags } from "../../../apps/cli/src/items.ts";
import { registerProject } from "../../../apps/cli/src/project.ts";
import { addTeam } from "../../../apps/cli/src/team.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";
import { enqueueSpinoff, markSpinoffReady } from "../../cli-coord/src/commands/spinoff.ts";

test("two Postgres clients racing each spike review share one answer until feedback", async () => {
  const db = await freshPgDatabase({ empty: true });
  const connection = db.options as unknown as Record<string, unknown>;
  let a: Store | undefined;
  let b: Store | undefined;
  try {
    a = await openStore({ kind: "postgres", connection });
    b = await openStore({ kind: "postgres", connection, migrate: false });
    await addTeam(a, { name: "alpha" });
    const project = await registerProject(a, { name: "sample", kind: "side", team: "alpha" });
    const id = await createItem(a, { type: "task", title: "research", projectId: project.id });
    await addTags(a, id, ["spike"]);
    const { row } = await enqueueSpinoff(a, { ticketRef: id, repo: "/r", branch: "research", mode: "interactive", brief: "research" });
    await a.q.update(a.t.spinoff).set({ status: "launched", item_id: id }).where(eq(a.t.spinoff.id, row.id));
    const submit = (client: Store) => markSpinoffReady(client, { ...row, status: "launched", item_id: id }, { note: "claims-review: 0 cut, 0 open" });
    const answers = new Set<number>();
    for (let round = 0; round < 3; round++) {
      if (round) await removeTags(a, id, ["needs-owner"]);
      const [first, second] = await Promise.all([submit(a), submit(b)]);
      expect(first.answer?.team).toBe("alpha");
      expect(second.answer).toEqual(first.answer);
      answers.add(first.answer!.id);
    }
    expect(answers.size).toBe(3);
  } finally {
    await a?.close();
    await b?.close();
    await db.drop();
  }
}, 30_000);
