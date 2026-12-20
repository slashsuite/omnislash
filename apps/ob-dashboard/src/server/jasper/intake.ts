import { createServerFn } from "@tanstack/react-start";
import { AppError, UsageError } from "../../../../cli/src/errors.ts";
import { validateWorkspace } from "./workspace.ts";
import { createRequest, intakeView, releaseWorkspace, saveRequest } from "../../../../cli/src/release-intake.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { providedStore } from "../../../provided-store.ts";
import { journeyRequest } from "../../../../cli/src/jasper-smoke.ts";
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
    return { ...view, workspace, canEdit };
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
      if (error instanceof AppError || error instanceof UsageError) return { error: error.message };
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
      if (error instanceof AppError || error instanceof UsageError) return { error: error.message };
      throw error;
    }
  });
