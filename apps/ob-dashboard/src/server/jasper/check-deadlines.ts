import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { readDeadlines, saveDeadline, type DeadlineInput, type Deadlines } from "../../../../cli/src/check-deadlines.ts";
import type { Store } from "../../../../cli/src/db/store.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { providedStore } from "../../../provided-store.ts";
import { requestSession } from "./session.ts";

type Session = { person: { staff: unknown; personId: number }; smoke: boolean } | null;

export const deadlinesFor = createServerOnlyFn(async (store: Store, session: Session, target: Parameters<typeof readDeadlines>[3],
  checks: Parameters<typeof readDeadlines>[4], today = new Date().toISOString().slice(0, 10)): Promise<Deadlines | null> => {
  if (!session?.person.staff || session.smoke) return null;
  return readDeadlines(store, staffDirectoryFor(store), session.person.personId, target, checks, today);
});

export const writeDeadline = createServerOnlyFn(async (store: Store, session: Session, data: DeadlineInput) => {
  if (!session?.person.staff || session.smoke) return { error: "Sign in as the assigned PM." };
  try {
    await saveDeadline(store, staffDirectoryFor, session.person.personId, data);
    return { error: null };
  } catch (error) {
    switch (error instanceof Error && error.message) {
      case "Stale deadline": return { error: "This deadline changed. Reload before trying again." };
      case "Duplicate deadline": return { error: "This deadline is already saved." };
      case "Invalid deadline": return { error: "Check the date and release details." };
      case "Deadline edit denied":
      case "not an active staff member":
      case "A known release is required.":
        return { error: "Could not save the deadline. Reload to check your access and the release stage." };
      default:
        console.error("Unexpected failure saving a release check deadline");
        return { error: "Could not confirm the save. Reload before trying again." };
    }
  }
});

export const updateDeadline = createServerFn({ method: "POST" })
  .validator((data: DeadlineInput) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    return writeDeadline(await providedStore(), session, data);
  });
