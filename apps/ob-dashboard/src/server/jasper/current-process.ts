import { primaryPmName } from "./check-actors.ts";
import { createServerFn } from "@tanstack/react-start";
import { AppError, UsageError } from "../../../../cli/src/errors.ts";
import { processRecord, writeProcess } from "../../../../cli/src/current-process.ts";
import { intakeView, releaseWorkspace } from "../../../../cli/src/release-intake.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { providedStore } from "../../../provided-store.ts";
import { baselineView, writeBaseline } from "../../../../cli/src/baseline.ts";
import { ioRouting, mayDecide, ownsWrite, resolveActor } from "../../../../cli/src/staff.ts";
import { requestSession } from "./session.ts";

export const getCurrentProcess = createServerFn()
  .validator((data: { initiative: string; release: string }) => data)
  .handler(async ({ data }) => {
    try {
      const session = await requestSession();
      if (!session) return null;
      if (!session.person.staff || session.smoke) return { kind: "denied" } as const;
      const s = await providedStore(),
        directory = staffDirectoryFor(s);
      const workspace = await releaseWorkspace(s, data.initiative, data.release);
      if (!workspace) return { kind: "missing" } as const;
      const view = await intakeView(s, directory, session.person.personId, data.initiative, data.release);
      if (view.kind !== "ok") return view;
      const { initiative, release } = view;
      if (initiative.smoke_run_id !== null || initiative.workspace !== workspace)
        return { kind: "missing" } as const;
      const actor = await resolveActor(s, directory, { personId: session.person.personId }, { releaseId: release.id });
      if (!actor) return { kind: "denied" } as const;
      if (release.stage === 1) return { kind: "early", state: release.state } as const;
      const record = await processRecord(s, release.id);
      const baseline = await baselineView(s, { initiative: data.initiative, release: data.release, workspace });
      const hold = record.hold;
      const route = await ioRouting(s, directory);
      const signer = await resolveActor(
        s,
        directory,
        { personId: session.person.personId },
        { releaseId: release.id, decision: "agree_baseline" },
      );
      const open = !hold && release.stage === 2 && release.state === "active";
      return {
        kind: "ok" as const,
        workspace,
        title: initiative.title,
        stage: release.stage,
        state: release.state,
        hold,
        record,
        drafter: record.revision === 0 ? await primaryPmName(s, data.initiative, directory) : null,
        baseline,
        canAgree: open && !baseline.hold && !!signer && mayDecide(signer, "agree_baseline"),
        canApprove:
          open && !baseline.hold && mayDecide(actor, "approve_staff_record_rule") && [...route.io, ...route.deputyIo].includes(actor.email),
        canEdit: open && ownsWrite(actor, "edit_process"),
        canProcess: open && ownsWrite(actor, "validate_process"),
        canData: open && ownsWrite(actor, "validate_map"),
      };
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
      if (error instanceof AppError || error instanceof UsageError) return { error: error.message };
      throw error;
    }
  });
