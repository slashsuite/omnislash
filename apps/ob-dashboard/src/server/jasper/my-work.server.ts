import { eq, inArray } from "../../../../cli/src/db/orm.ts";
import type { Store } from "../../../../cli/src/db/store.ts";
import { intakeView } from "../../../../cli/src/release-intake.ts";
import { releaseRegister } from "../../../../cli/src/releases.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { checkActions } from "../../lib/check-actions.ts";
import { checkActors } from "./check-actors.ts";
import { scopingFor } from "./scoping-facts.ts";

type Session = { person: { staff: unknown; personId: number }; smoke: boolean };
type Task = { id: string; title: string; area: "intake" | "scoping"; check: string; role: string; text: string };
export type Work = { owned: number | null; near: number | null; open: number | null; tasks: Task[] };

export async function myWork(store: Store, session: Session | null, workspace: "live" | "test"): Promise<Work | null> {
  if (!session?.person.staff) return null;
  const { person, smoke } = session;
  try {
    const p = store.t.signinPerson;
    const [viewer] = await store.q.select({ email: p.email }).from(p).where(eq(p.id, person.personId));
    if (!viewer?.email) return null;
    const { rows } = await releaseRegister(store, { workspace, state: "active" });
    const company = await store.q.query.staffRole.findMany({
      columns: { role: true, email: true }, where: (r, { isNull }) => isNull(r.ended_at),
    });
    const keys = [...new Set(rows.map(row => row.initiative_key))];
    const projects = keys.length ? await store.q.query.projectRole.findMany({
      columns: { initiative_key: true, role: true, email: true },
      where: (r, { and, isNull }) => and(isNull(r.ended_at), inArray(r.initiative_key, keys)),
    }) : [];
    let owned = 0, near = 0, incomplete = false, next = 0;
    const ordered: Task[][] = rows.map(() => []);
    async function worker() {
      while (next < rows.length) {
        const index = next++;
        const { id, title, stage, initiative_key: initiative } = rows[index]!;
        const assigned = projects.filter(r => r.initiative_key === initiative);
        function mine(role: string) {
          if (role === "Requester" || role === "Evidence owner") return false;
          const source = ["PM", "Sponsor", "Business owner"].includes(role) ? assigned : company;
          const holders = source.filter(r => r.role === role.toLowerCase().replace(" ", "_"));
          return holders.length === 1 && holders[0]!.email === viewer!.email &&
            (role !== "PM" || company.some(r => r.role === "pm" && r.email === viewer!.email));
        }
        const owner = mine("Sponsor") || mine("Business owner");
        if (owner) owned++;
        if (stage !== 1 && stage !== 3) continue;
        const release = id.split("/")[1]!;
        const area = stage === 1 ? "intake" : "scoping";
        try {
          const view = stage === 1
            ? await intakeView(store, staffDirectoryFor(store), person.personId, initiative, release)
            : await scopingFor(store, person, initiative, release, smoke ? undefined : person.personId);
          const facts = "kind" in view ? (view.kind === "ok" ? view : null) : view.signedIn ? view.view : null;
          if (!facts?.checks.length) {
            incomplete = true;
            continue;
          }
          const context = await checkActors(store, {
            workspace, initiative, release, area, checks: facts.checks, smoke: true,
            hold: "hold" in facts && !!facts.hold,
          });
          if (context.hold === undefined) {
            incomplete = true;
            continue;
          }
          for (const { check, action } of checkActions(area, facts.checks, context).rows) {
            if (action && mine(action.role)) ordered[index]!.push({ id, title, area, check: check.id, ...action });
          }
          if (owner && stage === 3 && facts.checks.filter(check => !check.pass).length <= 1) near++;
        } catch {
          console.error("Jasper work checks unavailable", id);
          incomplete = true;
        }
      }
    }
    await Promise.all([worker(), worker()]);
    const tasks = ordered.flat();
    return { owned, near: incomplete ? null : near, open: incomplete ? null : tasks.length, tasks };
  } catch {
    console.error("Jasper work assignments or register unavailable");
    return { owned: null, near: null, open: null, tasks: [] };
  }
}
