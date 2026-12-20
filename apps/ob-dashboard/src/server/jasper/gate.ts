import { releaseWorkspace } from "../../../../cli/src/release-intake.ts";
import { createServerFn } from "@tanstack/react-start";
import { AppError, UsageError } from "../../../../cli/src/errors.ts";
import { refusePlan, scopedGateView } from "../../../../cli/src/scoped-gate.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { providedStore } from "../../../provided-store.ts";
import { getJasperSession } from "./session.ts";

const text = (value: unknown) => typeof value === "string" ? value : "";

export const getScopedGate = createServerFn()
  .validator((data: { initiative: string; release: string }) => ({
    initiative: text(data?.initiative), release: text(data?.release),
  }))
  .handler(async ({ data }) => {
    if (!(await getJasperSession())?.staff) return null;
    const store = await providedStore();
    try {
      const workspace = await releaseWorkspace(store, data.initiative, data.release);
      if (!workspace) return null;
      return { ...await scopedGateView(store, data.initiative + "/" + data.release), workspace };
    } catch (error) {
      if (error instanceof AppError) return { error: error.message };
      throw error;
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
      if (error instanceof AppError || error instanceof UsageError) return { error: error.message };
      throw error;
    }
  });
