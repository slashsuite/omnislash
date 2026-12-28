import { nextStep } from "./messages.ts";
import { deadlinesFor } from "./check-deadlines.ts";
import { checkActors } from "./check-actors.ts";
import { createServerFn } from "@tanstack/react-start";
import { AppError, UsageError } from "../../../../cli/src/errors.ts";
import { validateWorkspace } from "./workspace.ts";
import { createRequest, intakeView, releaseWorkspace, saveRequest } from "../../../../cli/src/release-intake.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { providedStore } from "../../../provided-store.ts";
import { journeyRequest } from "../../../../cli/src/jasper-smoke.ts";
import { reviewIntake } from "../../../../cli/src/intake-review.ts";
import { mayDecide, ownsWrite, resolveActor } from "../../../../cli/src/staff.ts";
import { requestSession } from "./session.ts";

export const getIntake = createServerFn()
  .validator((data: { initiative: string; release: string }) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    if (!session) return null;
    const store = await providedStore();
    const view = await intakeView(store, staffDirectoryFor(store), session.person.personId, data.initiative, data.release);
    if (view.kind !== "ok") return view;
    const workspace = await releaseWorkspace(store, data.initiative, data.release);
    if (!workspace || workspace !== view.initiative.workspace) return { kind: "missingRelease" } as const;
    const canEdit = !session.smoke && view.initiative.smoke_run_id === null && view.release.stage === 1
      && view.release.state === "active" && view.request?.requested_by === `person:${session.person.personId}`;
    const open = !session.smoke && view.initiative.smoke_run_id === null && view.release.stage === 1
      && view.release.state === "active" && !!view.request && !view.hold && view.history[0]?.revision !== view.request.revision;
    const directory = staffDirectoryFor(store);
    const context = { releaseId: view.release.id };
    const caller = { personId: session.person.personId };
    const actor = open ? await resolveActor(store, directory, caller, context) : null;
    const decisions: ("start_discovery" | "send_back" | "reject")[] = [];
    if (actor) {
      for (const decision of ["start_discovery", "send_back", "reject"] as const) {
        if (decision === "start_discovery" && actor.discoveryPm) {
          decisions.push(decision);
          continue;
        }
        const authorized = mayDecide(actor, decision) ? actor
          : await resolveActor(store, directory, caller, { ...context, decision });
        if (authorized && mayDecide(authorized, decision)) decisions.push(decision);
      }
    }
    const checkContext = session.person.staff ? await checkActors(store, {
      ...data, workspace, smoke: session.smoke, area: "intake", checks: view.checks, hold: view.hold,
    }, directory) : {};
    const deadlines = await deadlinesFor(store, session, {
      initiative: data.initiative, release: data.release, workspace, area: "intake",
    }, view.checks);
    return { ...view, deadlines, workspace, checkContext, canEdit, decisions,
      canBudget: !!actor && (!!actor.discoveryPm || ownsWrite(actor, "discovery_budget")), canCheck: !!actor && ownsWrite(actor, "record_overlap") };
  });

export const createJasperRequest = createServerFn({ method: "POST" })
  .validator((data: Parameters<typeof createRequest>[3] & { workspace: "live" | "test" }) => ({ ...data, workspace: validateWorkspace(data.workspace) }))
  .handler(async ({ data }) => {
    const session = await requestSession();
    if (!session?.person.staff) return null;
    const store = await providedStore();
    try {
      if (session.smoke) {
        const result = await journeyRequest(store, staffDirectoryFor(store), session.token, session.domain, data);
        return "key" in result ? result : null;
      }
      return await createRequest(store, staffDirectoryFor(store), session.person, data);
    } catch (error) {
      if (error instanceof AppError || error instanceof UsageError) return { error: nextStep(error.message) };
      throw error;
    }
  });

export const saveJasperRequest = createServerFn({ method: "POST" })
  .validator((data: Parameters<typeof saveRequest>[3]) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    if (!session?.person.staff || session.smoke) return null;
    const store = await providedStore();
    try {
      return await saveRequest(store, staffDirectoryFor(store), session.person, data);
    } catch (error) {
      if (error instanceof AppError || error instanceof UsageError) return { error: nextStep(error.message) };
      throw error;
    }
  });

export const reviewJasperIntake = createServerFn({ method: "POST" })
  .validator((data: Parameters<typeof reviewIntake>[3]) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    if (!session?.person.staff || session.smoke) return null;
    const store = await providedStore();
    try {
      await reviewIntake(store, staffDirectoryFor(store), session.person, data);
      return { saved: true } as const;
    } catch (error) {
      if (error instanceof AppError || error instanceof UsageError) return { error: nextStep(error.message) };
      throw error;
    }
  });
