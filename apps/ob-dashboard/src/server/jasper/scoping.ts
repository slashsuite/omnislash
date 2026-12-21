import { UsageError, AppError } from "../../../../cli/src/errors.ts";
import { measureAccess, writeMeasure, type MeasureInput } from "../../../../cli/src/measure-definition.ts";
import { scopingAccess, type ScopingInput } from "../../../../cli/src/scoping-plan.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { scopingWrite } from "./scoping-write.ts";
import { releaseWorkspace } from "../../../../cli/src/release-intake.ts";
import { createServerFn } from "@tanstack/react-start";
import { providedStore } from "../../../provided-store.ts";
import { editableRecords, scopingFor } from "./scoping-facts.ts";
import { requestSession } from "./session.ts";

const input = (d: { initiative: string; release: string }) => {
  if (!d || typeof d.initiative !== "string" || typeof d.release !== "string")
    throw new Error("initiative and release required");
  return { initiative: d.initiative, release: d.release };
};

/** The Scoping page's data. A server function is also an HTTP endpoint, so it checks the session itself. */
export const getScoping = createServerFn({ method: "GET" })
  .validator(input)
  .handler(async ({ data }) => {
    const session = await requestSession();
    const person = session?.person;
    if (!session || !person?.staff) return { signedIn: false } as const;
    const store = await providedStore();
    const workspace = await releaseWorkspace(store, data.initiative, data.release);
    if (!workspace) return { signedIn: true, view: null } as const;
    const result = await scopingFor(store, person, data.initiative, data.release);
    if (session.smoke) return { ...result, workspace };
    const measureRoles = await measureAccess(
      store,
      staffDirectoryFor(store),
      data.initiative + "/" + data.release,
      person.personId,
    );
    const access = await scopingAccess(store, staffDirectoryFor(store), person.personId, { ...data, workspace });
    if (access.error)
      return {
        ...result,
        workspace,
        measureRoles,
        notice:
          measureRoles.owner && !measureRoles.pm
            ? "Planning records are read only for the business owner."
            : access.error,
      };
    return { ...result, workspace, measureRoles, records: await editableRecords(store, data.initiative, data.release) };
  });

export const saveJasperScoping = createServerFn({ method: "POST" })
  .validator((data: ScopingInput) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    const store = await providedStore();
    return scopingWrite(store, staffDirectoryFor(store), session, data);
  });

export const saveJasperMeasure = createServerFn({ method: "POST" })
  .validator((data: MeasureInput) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    if (!session?.person.staff || session.smoke) return { error: "Sign in with an assigned staff account." };
    const store = await providedStore();
    try {
      await writeMeasure(store, staffDirectoryFor(store), session.person, data);
      return { error: null };
    } catch (error) {
      return {
        error:
          error instanceof UsageError || error instanceof AppError
            ? error.message
            : "Could not save. Check your assignment and reload the current version.",
      };
    }
  });
