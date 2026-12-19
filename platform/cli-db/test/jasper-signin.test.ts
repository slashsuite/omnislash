import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { createSigninSession, findSigninSession, SESSION_SECONDS } from "../../../apps/cli/src/jasper-signin.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";

test("Postgres keeps identity across email changes and cascades sessions", async () => {
  const pg = await freshPgDatabase({ empty: true });
  const s = await openStore({ kind: "postgres", connection: pg.options as unknown as Record<string, unknown> });
  try {
    const person = { google_sub: "one", email: "first@example.com", name: "Sam", hd: "example.com" };
    const id = await createSigninSession(s, person, "first", 0);
    person.email = "New@example.com";
    expect(await createSigninSession(s, person, "second", 1)).toBe(id);
    expect(await findSigninSession(s, "first", person.hd, 2)).toEqual({ personId: id, email: "new@example.com", name: "Sam" });
    expect(await findSigninSession(s, "first", person.hd, SESSION_SECONDS * 1000)).toBeNull();
    expect(await findSigninSession(s, "second", "other.example.com", 2)).toBeNull();
    await s.q.delete(s.t.signinPerson).where(eq(s.t.signinPerson.id, id));
    expect(await s.q.select().from(s.t.signinSession)).toHaveLength(0);
  } finally {
    await s.close();
    await pg.drop();
  }
}, 30_000);
