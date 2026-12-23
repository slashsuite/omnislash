import { writeStaffRule } from "./scoping-staff-rules.ts";
import type { StaffRuleInput } from "../../../../cli/src/scoping-staff-rules.ts";
import { writePack } from "./scoping-pack.ts";
import type { PackInput } from "../../../../cli/src/scoping-pack.ts";
import { deadlinesFor } from "./check-deadlines.ts";
import { checkActors } from "./check-actors.ts";
import { UsageError, AppError } from "../../../../cli/src/errors.ts";
import { measureAccess, writeMeasure, type MeasureInput } from "../../../../cli/src/measure-definition.ts";
import { scopingAccess, type ScopingInput } from "../../../../cli/src/scoping-plan.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { scopingWrite } from "./scoping-write.ts";
import { releaseWorkspace } from "../../../../cli/src/release-intake.ts";
import { createServerFn } from "@tanstack/react-start";
import { providedStore } from "../../../provided-store.ts";
import { editableRecords, scopingFor } from "./scoping-facts.ts";
import { writeOverlap, type OverlapInput } from "./scoping-overlap.ts";
import { writeCost, type CostInput } from "./scoping-cost.ts";
import { writeConditions, type ConditionsInput } from "./scoping-conditions.ts";
import { writePlan, type PlanInput } from "./scoping-plans.ts";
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
    const scoped = await scopingFor(store, person, data.initiative, data.release, session.smoke ? undefined : person.personId);
    const checkContext = scoped.signedIn && scoped.view ? await checkActors(store, {
      ...data, workspace, smoke: session.smoke, area: "scoping", checks: scoped.view.checks,
    }) : {};
    const result = scoped.signedIn && scoped.view ? {
      ...scoped, checkContext, view: { ...scoped.view,
        deadlines: await deadlinesFor(store, session, { ...data, workspace, area: "scoping" }, scoped.view.checks) },
    } : { ...scoped, checkContext };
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
  });

export const saveJasperPlan = createServerFn({ method: "POST" })
  .validator((data: PlanInput) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    return writePlan(await providedStore(), session, data);
  });

export const saveJasperOverlap = createServerFn({ method: "POST" })
  .validator((data: OverlapInput) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    return writeOverlap(await providedStore(), session, data);
  });
export const saveJasperCost = createServerFn({ method: "POST" })
  .validator((data: CostInput) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    return writeCost(await providedStore(), session, data);
  });
export const saveJasperConditions = createServerFn({ method: "POST" })
  .validator((data: ConditionsInput) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    return writeConditions(await providedStore(), session, data);
  });

export const saveJasperPack = createServerFn({ method: "POST" })
  .validator((data: PackInput) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    return writePack(await providedStore(), session, data);
  });

export const saveJasperStaffRule = createServerFn({ method: "POST" })
  .validator((data: StaffRuleInput) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    return writeStaffRule(await providedStore(), session, data);
  });
