import { baselineView } from "../../../../cli/src/baseline.ts";
import { processRecord } from "../../../../cli/src/current-process.ts";
import { processAction, processNext } from "../../lib/process-next.ts";
import type { Store } from "../../../../cli/src/db/store.ts";
import { intakeView } from "../../../../cli/src/release-intake.ts";
import { releaseRegister } from "../../../../cli/src/releases.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { checkActions } from "../../lib/check-actions.ts";
import { checkActors, holderName } from "./check-actors.ts";
import { scopingFor } from "./scoping-facts.ts";
import { validateWorkspace } from "./workspace.ts";

type Query = { workspace: "live" | "test"; ids: string[] };
type Session = { person: { staff: unknown; personId: number }; smoke: boolean };
export type Actions = Record<string, { role: string; text: string; name?: string }>;

export function validateActions(data: Query) {
  const workspace = validateWorkspace(data?.workspace);
  const ids = data.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 10 || new Set(ids).size !== ids.length ||
    !ids.every(id => typeof id === "string" && /^(PRJ|TEST)-[1-9]\d{0,15}\/R[1-9]\d{0,15}$/.test(id)))
    throw new Error("Invalid release IDs");
  return { workspace, ids };
}

export function firstAction(...args: Parameters<typeof checkActions>) {
  const first = checkActions(...args).rows.find(row => row.action);
  return first?.action ?? (args[0] === "intake"
    ? { role: args[2]?.noSponsor ? "PM" : "Sponsor", text: "Review intake" }
    : { role: "PM", text: "Review readiness" });
}

export async function projectActions(store: Store, session: Session | null, query: Query): Promise<Actions> {
  if (!session?.person.staff) return {};
  const { workspace, ids } = query;
  const { person, smoke } = session;
  const { rows } = await releaseRegister(store, { workspace, state: "active" });
  const page = rows.filter(row => ids.includes(row.id));
  if (page.length !== ids.length) return {};
  const result: Actions = {};
  const directory = staffDirectoryFor(store);
  const asked = new Map<string, ReturnType<typeof directory.employment>>();
  // A holder can appear on several releases in one batch.
  const once: typeof directory = {
    employment(email) {
      const answer = asked.get(email) ?? directory.employment(email);
      asked.set(email, answer);
      return answer;
    },
  };
  async function add(id: string, action: Actions[string]) {
    result[id] = action;
    const name = smoke ? null : await holderName(store, id.split("/")[0]!, action.role, once);
    if (name) result[id] = { ...action, name };
  }

  async function worker() {
    for (let row = page.pop(); row; row = page.pop()) {
      const { stage, id } = row;
      if (stage > 3) continue;
      const [initiative, release] = id.split("/") as [string, string];
      try {
        if (stage === 2) {
          if (smoke) continue;
          const view = await intakeView(store, staffDirectoryFor(store), person.personId, initiative, release);
          if (view.kind !== "ok") continue;
          const record = await processRecord(store, id);
          const baseline = await baselineView(store, { initiative, release, workspace });
          const action = processAction(processNext(record, baseline));
          if (action) await add(id, action);
          continue;
        }
        const area = stage === 1 ? "intake" : "scoping";
        const view = stage === 1
          ? await intakeView(store, staffDirectoryFor(store), person.personId, initiative, release)
          : await scopingFor(store, person, initiative, release, smoke ? undefined : person.personId);
        const facts = "kind" in view ? (view.kind === "ok" ? view : null) : view.signedIn ? view.view : null;
        if (!facts?.checks.length) continue;
        const context = await checkActors(store, {
          workspace, initiative, release, area, checks: facts.checks, smoke: true,
          hold: "hold" in facts && !!facts.hold,
        });
        await add(id, firstAction(area, facts.checks, context));
      } catch {
        console.error("Jasper project action unavailable", id);
      }
    }
  }
  await Promise.all([worker(), worker()]);
  return result;
}
