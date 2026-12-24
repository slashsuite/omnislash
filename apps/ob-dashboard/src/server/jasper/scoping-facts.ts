import { planList } from "../../../../cli/src/commands/plan.ts";
import type { Store } from "../../../../cli/src/db/store.ts";
import { loadScoping, type ScopingView } from "../../../../cli/src/scoping-facts.ts";

export { NOT_RECORDED } from "../../../../cli/src/release-facts.ts";
export { loadScoping, type ScopingView };

export type ScopingResult = { signedIn: false } | { signedIn: true; view: ScopingView | null };

/** The session guard: nobody signed in gets no release data. */
export async function scopingFor(s: Store, person: unknown, initiative: string, release: string, planReaderId?: number): Promise<ScopingResult> {
  if (!person) return { signedIn: false };
  return { signedIn: true, view: await loadScoping(s, initiative, release, planReaderId) };
}

export async function editableRecords(s: Store, initiative: string, release: string) {
  const rows = await planList(s, { initiative, release });
  return rows.filter(x => ["scope", "requirement", "criterion", "question", "action", "risk"].includes(x.kind))
    .map(x => {
      const fields: Record<string, string | boolean> = { owner: x.owner ?? "", due: x.due ?? "" };
      if (x.kind === "scope") fields.scope_state = x.scope_state ?? "";
      if (x.kind === "requirement") Object.assign(fields, { scope_state: x.scope_state ?? "", priority: x.priority ?? "", scope: x.scope_key ?? "", step: String(x.step ?? "") });
      if (x.kind === "criterion") fields.covers = x.covers ?? "";
      if (x.kind === "question") fields.test = x.test_key ?? "";
      if (x.kind === "question" || x.kind === "risk") fields.blocking = x.blocking === 1;
      return { id: x.id, key: x.key, kind: x.kind, revision: x.revision, title: x.title, fields };
    });
}
