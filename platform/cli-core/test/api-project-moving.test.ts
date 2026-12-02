// A project that is moving to another server refuses writes over the API, the admin token's included, with
// 409 project_moving naming the move. Another project's writes and every read still answer.
import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { ADMIN_TOKEN, withScopedApi } from "./scoped-api-harness.ts";

test("an admin write to a moving project is 409 project_moving; beta writes and alpha reads still answer", async () => {
  await withScopedApi([], async ({ store, call }) => {
    const before = await call("/items", { token: ADMIN_TOKEN, method: "POST", body: { type: "task", title: "before the move", project: "alpha" } });
    expect(before.status).toBe(201);
    const t = store.t.project;
    await store.q.update(t).set({ status: "moving" }).where(eq(t.id, "alpha"));

    const refused = await call("/items", { token: ADMIN_TOKEN, method: "POST", body: { type: "task", title: "during the move", project: "alpha" } });
    expect(refused.status).toBe(409);
    expect(refused.text).toContain("project_moving");
    expect(refused.text).toContain("alpha is moving to the team server; writes are paused");

    const edit = await call(`/items/${before.body.id}/edit`, { token: ADMIN_TOKEN, method: "POST", body: { title: "renamed" } });
    expect(edit.status).toBe(409);

    const beta = await call("/items", { token: ADMIN_TOKEN, method: "POST", body: { type: "task", title: "beta keeps working", project: "beta" } });
    expect(beta.status).toBe(201);

    const read = await call("/items?project=alpha", { token: ADMIN_TOKEN });
    expect(read.status).toBe(200);
    expect(JSON.stringify(read.body)).toContain("before the move");
  });
}, 60_000);
