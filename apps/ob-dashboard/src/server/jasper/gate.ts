import { nextStep } from "./messages.ts";
import { frozenBy, gateSigning, writeSignature } from "./gate-signing.server.ts";
import type { GateRequest } from "../../../../cli/src/sign-gate.ts";
import { projectPreview } from "./project-previews.server.ts";
import { createServerFn } from "@tanstack/react-start";
import { AppError, UsageError } from "../../../../cli/src/errors.ts";
import { refusePlan, scopedGateView } from "../../../../cli/src/scoped-gate.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { providedStore } from "../../../provided-store.ts";
import { getJasperSession, requestSession } from "./session.ts";

const text = (value: unknown) => typeof value === "string" ? value : "";

export const getScopedGate = createServerFn()
  .validator((data: { initiative: string; release: string }) => ({
    initiative: text(data?.initiative), release: text(data?.release),
  }))
  .handler(async ({ data }) => {
    try {
      const session = await requestSession();
      if (!session?.person.staff) return null;
      const store = await providedStore();
      const preview = await projectPreview(store, session, data.initiative, data.release);
      if (!preview) return null;
      if (preview.stage < 4) return { kind: "early", ...preview } as const;
      const view = await scopedGateView(store, data.initiative + "/" + data.release);
      if (view.snapshot) {
        view.snapshot.frozen_by = await frozenBy(store, data.initiative, view.snapshot.frozen_by, session.smoke);
      }
      const signing = view.snapshot ? await gateSigning(store, session, view) : null;
      return { kind: "gate", ...view, signing, workspace: preview.workspace as "test" | "live" } as const;
    } catch {
      console.error("Jasper Scoped gate read failed");
      return { kind: "failed" } as const;
    }
  });

export const refuseScopedGate = createServerFn({ method: "POST" })
  .validator((data: { releaseId: string; snapshotId: string; reason: string }) => ({
    releaseId: text(data?.releaseId), snapshotId: text(data?.snapshotId), reason: text(data?.reason),
  }))
  .handler(async ({ data }) => {
    const person = await getJasperSession();
    if (!person) return { error: "Your session has ended. Sign in again." };
    const store = await providedStore();
    try {
      await refusePlan(store, { directory: staffDirectoryFor(store) }, { personId: person.personId }, data);
      return { ok: true as const };
    } catch (error) {
      if (error instanceof AppError && error.message === `${data.snapshotId} is not the newest snapshot of ${data.releaseId}`) {
        return { error: "This package changed. Reload the gate before trying again." };
      }
      if (error instanceof AppError || error instanceof UsageError) return { error: nextStep(error.message) };
      throw error;
    }
  });

export const signScopedGate = createServerFn({ method: "POST" })
  .validator((data: GateRequest) => data)
  .handler(async ({ data }) => {
    const person = await getJasperSession();
    if (!person) return { error: "Your session has ended. Sign in again." };
    return writeSignature(await providedStore(), { person, smoke: false }, data);
  });
