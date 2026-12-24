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

export { editableRecords } from "../../../../cli/src/scoping-save-planning.ts";
