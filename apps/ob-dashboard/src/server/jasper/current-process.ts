import { nextStep } from "./messages.ts";
import { primaryPmName } from "./check-actors.ts";
import { createServerFn } from "@tanstack/react-start";
import { AppError, UsageError } from "../../../../cli/src/errors.ts";
import { writeProcess } from "../../../../cli/src/current-process.ts";
import { currentProcessView } from "../../../../cli/src/person-process.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { providedStore } from "../../../provided-store.ts";
import { writeBaseline } from "../../../../cli/src/baseline.ts";
import { requestSession } from "./session.ts";

export const getCurrentProcess = createServerFn()
  .validator((data: { initiative: string; release: string }) => data)
  .handler(async ({ data }) => {
    try {
      const session = await requestSession();
      if (!session) return null;
      if (!session.person.staff || session.smoke) return { kind: "denied" } as const;
      const s = await providedStore();
      const view = await currentProcessView(s, session.person.personId, data);
      if (view.kind !== "ok") return view;
      return { ...view, drafter: view.record.revision === 0 ? await primaryPmName(s, data.initiative) : null };
    } catch {
      console.error("Jasper Current process read failed");
      return { kind: "missing" } as const;
    }
  });

export const saveCurrentProcess = createServerFn({ method: "POST" })
  .validator((data: Parameters<typeof writeProcess>[3] | Parameters<typeof writeBaseline>[3]) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    if (!session?.person.staff || session.smoke) return null;
    const s = await providedStore();
    try {
      if (data && typeof data === "object" && "version" in data)
        await writeBaseline(s, staffDirectoryFor(s), session.person, data);
      else await writeProcess(s, staffDirectoryFor(s), session.person, data);
      return { saved: true } as const;
    } catch (error) {
      if (error instanceof AppError || error instanceof UsageError) return { error: nextStep(error.message) };
      throw error;
    }
  });
