import type { Store } from "./db/store.ts";
import { UsageError, AppError } from "./errors.ts";
import { writeMeasure, type MeasureInput } from "./measure-definition.ts";
import { staffDirectoryFor } from "./staff-admin.ts";

export async function saveMeasure(store: Store,
  session: { person: { personId: number; staff: unknown }; smoke: boolean } | null, data: MeasureInput) {
  if (!session?.person.staff || session.smoke) return { error: "Sign in with an assigned staff account." };
  try {
    await writeMeasure(store, staffDirectoryFor(store), session.person, data);
    return { error: null };
  } catch (error) {
    if (error instanceof UsageError || error instanceof AppError) {
      if (error.message === "Release frozen.") return { error: "This package is frozen. Reload Scoping." };
      if (error.message.startsWith("held for") || error.message === "Release on hold.")
        return { error: "Input held for review. Nothing was saved." };
      if (error.message.startsWith("Looks like"))
        return { error: "Remove sensitive information and save again." };
      if (error.message.startsWith("Check measure fields"))
        return { error: "Check the fields, unique measure keys and numeric limits." };
      return { error: "Check your assignment and reload the latest version before trying again." };
    }
    console.error("Unexpected failure saving Jasper measures");
    return { error: "Could not confirm the save. Reload Scoping before trying again." };
  }
}
