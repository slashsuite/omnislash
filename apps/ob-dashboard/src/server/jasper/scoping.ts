import { writeFreeze, type FreezeInput } from "./freeze.ts";
import { evidenceOwners, writeAssignment, writeConfirmation } from "./scoping-evidence.ts";
import type { AssignInput, ConfirmInput } from "../../../../cli/src/scoping-evidence.ts";
import { writeStaffRule } from "./scoping-staff-rules.ts";
import type { StaffRuleInput } from "../../../../cli/src/scoping-staff-rules.ts";
import { writePack } from "./scoping-pack.ts";
import type { PackInput } from "../../../../cli/src/scoping-pack.ts";
import { deadlinesFor } from "./check-deadlines.ts";
import { checkActors } from "./check-actors.ts";
import { saveMeasure } from "../../../../cli/src/scoping-save-measure.ts";
import { measureAccess, type MeasureInput } from "../../../../cli/src/measure-definition.ts";
import { scopingAccess, type ScopingInput } from "../../../../cli/src/scoping-plan.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { scopingWrite } from "./scoping-write.ts";
import { releaseWorkspace } from "../../../../cli/src/release-intake.ts";
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { providedStore } from "../../../provided-store.ts";
import { editableRecords, scopingFor } from "./scoping-facts.ts";
import { writeOverlap, type OverlapInput } from "../../../../cli/src/scoping-save-overlap.ts";
import { writePrivacy, type PrivacyInput } from "../../../../cli/src/scoping-save-privacy.ts";
import { writeCost, type CostInput } from "../../../../cli/src/scoping-save-cost.ts";
import { writeConditions, type ConditionsInput } from "../../../../cli/src/scoping-save-conditions.ts";
import { writePlan, type PlanInput } from "../../../../cli/src/scoping-save-plans.ts";
import { requestSession } from "./session.ts";

const input = (d: { initiative: string; release: string }) => {
  if (!d || typeof d.initiative !== "string" || typeof d.release !== "string")
    throw new Error("initiative and release required");
  return { initiative: d.initiative, release: d.release };
};

export const scopingResponse = createServerOnlyFn(async (
    store: Awaited<ReturnType<typeof providedStore>>,
    session: { person: { personId: number; staff: unknown }; smoke: boolean } | null,
    data: ReturnType<typeof input>,
  ) => {
    const person = session?.person;
    if (!session || !person?.staff) return { signedIn: false } as const;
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
    if (session.smoke) return { ...result, workspace } as const;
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
      } as const;
    return { ...result, workspace, measureRoles, owners: await evidenceOwners(store), records: await editableRecords(store, data.initiative, data.release) } as const;
  });

/** The Scoping page's data. A server function is also an HTTP endpoint, so it checks the session itself. */
export const getScoping = createServerFn({ method: "GET" })
  .validator(input)
  .handler(async ({ data }) => {
    const session = await requestSession();
    return scopingResponse(await providedStore(), session, data);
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
    return saveMeasure(await providedStore(), session, data);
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
export const saveJasperPrivacy = createServerFn({ method: "POST" })
  .validator((data: PrivacyInput) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    return writePrivacy(await providedStore(), session, data);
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

export const assignJasperEvidence = createServerFn({ method: "POST" })
  .validator((data: AssignInput) => data)
  .handler(async ({ data }) => writeAssignment(await providedStore(), await requestSession(), data));

export const confirmJasperEvidence = createServerFn({ method: "POST" })
  .validator((data: ConfirmInput) => data)
  .handler(async ({ data }) => writeConfirmation(await providedStore(), await requestSession(), data));

export const freezeJasperPackage = createServerFn({ method: "POST" })
  .validator((data: FreezeInput) => data)
  .handler(async ({ data }) => writeFreeze(await providedStore(), await requestSession(), data));
