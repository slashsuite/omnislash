import type { Store } from "../../../../cli/src/db/store.ts";
import { loadScoping, type ScopingView as SharedView } from "../../../../cli/src/scoping-facts.ts";

import { lastRefusal } from "../../../../cli/src/scoped-gate.ts";
import { smokeSubject } from "../../../../cli/src/jasper-signin.ts";

export { NOT_RECORDED } from "../../../../cli/src/release-facts.ts";
export { loadScoping };
export type ScopingView = SharedView & { returned?: { reason: string; date: string } };

export type ScopingResult = { signedIn: false } | { signedIn: true; view: ScopingView | null };

/** The session guard: nobody signed in gets no release data. */
export async function scopingFor(s: Store, person: unknown, initiative: string, release: string, planReaderId?: number): Promise<ScopingResult> {
  if (!person) return { signedIn: false };
  const view = await loadScoping(s, initiative, release, planReaderId);
  if (view && planReaderId !== undefined && !await smokeSubject(s, planReaderId).catch(() => true)) {
    const returned = await lastRefusal(s, initiative + "/" + release);
    if (returned) return { signedIn: true, view: { ...view, returned } };
  }
  return { signedIn: true, view };
}

export { editableRecords } from "../../../../cli/src/scoping-save-planning.ts";
