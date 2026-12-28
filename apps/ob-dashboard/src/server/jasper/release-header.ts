import { createServerFn } from "@tanstack/react-start";
import { intakeView, releaseWorkspace } from "../../../../cli/src/release-intake.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { providedStore } from "../../../provided-store.ts";
import { requestSession } from "./session.ts";

const none = { kind: "none" } as const;

const input = (d: { initiative: string; release: string }) => {
  if (!d || typeof d.initiative !== "string" || typeof d.release !== "string")
    throw new Error("initiative and release required");
  return { initiative: d.initiative, release: d.release };
};

export const getReleaseHeader = createServerFn({ method: "GET" })
  .validator(input)
  .handler(async ({ data }) => {
    const session = await requestSession();
    if (!session) return none;
    const store = await providedStore();
    const workspace = await releaseWorkspace(store, data.initiative, data.release);
    if (!workspace) return none;
    const view = await intakeView(store, staffDirectoryFor(store), session.person.personId, data.initiative, data.release);
    if (view.kind !== "ok" || view.initiative.workspace !== workspace) return none;
    const { initiative, release, stages, requester, sponsor, request } = view;
    return {
      kind: "ok" as const, workspace, initiative: initiative.key, title: initiative.title, business: initiative.business,
      release: `R${release.seq}`, stage: release.stage, stageName: stages[release.stage], state: release.state,
      requester, sponsor, hasStakeholders: view.hasStakeholders, version: request?.revision ?? null,
    };
  });
