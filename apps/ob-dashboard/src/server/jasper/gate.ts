import type { Store } from "../../../../cli/src/db/store.ts";
import { projectPreview } from "./project-previews.server.ts";
import { createServerFn } from "@tanstack/react-start";
import { AppError, UsageError } from "../../../../cli/src/errors.ts";
import { refusePlan, scopedGateView } from "../../../../cli/src/scoped-gate.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { providedStore } from "../../../provided-store.ts";
import { getJasperSession, requestSession } from "./session.ts";

const text = (value: unknown) => typeof value === "string" ? value : "";

async function frozenBy(store: Store, key: string, actor: string, smoke: boolean) {
  if (actor.includes("@")) return "Staff member";
  if (!actor.startsWith("person:")) return actor;
  const id = Number(actor.slice(7));
  if (smoke || actor !== "person:" + id || !Number.isSafeInteger(id) || id <= 0) return "Staff member";
  const initiative = await store.q.query.initiative.findFirst({
    columns: { smoke_run_id: true }, where: (i, { eq }) => eq(i.key, key),
  });
  if (initiative?.smoke_run_id !== null) return "Staff member";
  const row = await store.q.query.signinPerson.findFirst({
    columns: { name: true }, where: (person, { eq }) => eq(person.id, id),
  });
  const name = row?.name.trim();
  return name && /^[\p{L}][\p{L}\p{M} .’'-]*$/u.test(name) ? name : "Staff member";
}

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
      return { kind: "gate", ...view, workspace: preview.workspace } as const;
    } catch {
      console.error("Jasper Scoped gate read failed");
      return null;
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
