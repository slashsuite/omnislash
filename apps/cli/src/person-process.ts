import { processRecord, writeProcess } from "./current-process.ts";
import { intakeView, releaseWorkspace } from "./release-intake.ts";
import { staffDirectoryFor } from "./staff-admin.ts";
import { baselineView, writeBaseline } from "./baseline.ts";
import { soloPerson, ioRouting, mayDecide, ownsWrite, resolveActor } from "./staff.ts";
import type { Store } from "./db/store.ts";
import { UsageError } from "./errors.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { fields, personTarget } from "./person-intake.ts";

export async function currentProcessView(s: Store, personId: number, data: { initiative: string; release: string }) {
  if (await smokeSubject(s, personId)) return { kind: "denied" } as const;
  const directory = staffDirectoryFor(s);
  const workspace: "live" | "test" | null = await releaseWorkspace(s, data.initiative, data.release);
  if (!workspace) return { kind: "missing" } as const;
  const view = await intakeView(s, directory, personId, data.initiative, data.release);
  if (view.kind !== "ok") return view;
  const { initiative, release } = view;
  if (initiative.smoke_run_id !== null || initiative.workspace !== workspace)
    return { kind: "missing" } as const;
  const actor = await resolveActor(s, directory, { personId }, { releaseId: release.id });
  if (!actor) return { kind: "denied" } as const;
  if (release.stage === 1) return { kind: "early", state: release.state } as const;
  const record = await processRecord(s, release.id);
  const baseline = await baselineView(s, { initiative: data.initiative, release: data.release, workspace });
  const hold = record.hold;
  const route = await ioRouting(s, directory);
  const signer = await resolveActor(
    s,
    directory,
    { personId },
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
    baseline: { ...baseline, soloMode: await soloPerson(s, data.initiative) === actor.email },
    canAgree: open && !baseline.hold && !!signer && mayDecide(signer, "agree_baseline"),
    canApprove:
      open && !baseline.hold && mayDecide(actor, "approve_staff_record_rule") && [...route.io, ...route.deputyIo].includes(actor.email),
    canEdit: open && ownsWrite(actor, "edit_process"),
    canProcess: open && ownsWrite(actor, "validate_process"),
    canData: open && ownsWrite(actor, "validate_map"),
  };
}

type Baseline = Parameters<typeof writeBaseline>[3];

function decodeVersion(value: unknown): Baseline["version"] {
  if (typeof value === "string") {
    try {
      const bytes = Buffer.from(value, "base64url");
      const version = JSON.parse(bytes.toString());
      if (bytes.toString("base64url") === value && version && typeof version === "object") return version;
    } catch { /* Invalid token */ }
  }
  throw new UsageError("Use the version from ob project process");
}

export async function personProcess(s: Store, person: { personId: number }, body: Record<string, unknown>) {
  fields(body, ["ref", "action"]);
  const target = await personTarget(s, body.ref);
  const directory = staffDirectoryFor(s);
  const a = body.action;
  const type = (a as { type?: unknown } | null)?.type;
  if (type === "show") {
    fields(a, ["type"]);
    const view = await currentProcessView(s, person.personId, target);
    if (view.kind === "early") throw new UsageError("Active stage 2 required");
    if (view.kind !== "ok") throw new UsageError(view.kind === "denied" ? "Active staff required" : "Release not found");
    const { version, ...baseline } = view.baseline;
    return { ...view, baseline: {
      ...baseline,
      ...(baseline.sr1Solo && { sr1Label: "Solo sign-off" }),
      ...(baseline.evidence?.solo && { label: "Solo sign-off" }),
    }, version: Buffer.from(JSON.stringify(version)).toString("base64url") };
  }
  if (type === "save" || type === "data" || type === "process") {
    fields(a, type === "save" ? ["type", "revision", "evidence"] : ["type", "revision"]);
    if (typeof a.revision !== "number") throw new UsageError("Revision required");
    const input = { ...target, revision: a.revision };
    await writeProcess(s, directory, person, type === "save"
      ? { ...input, action: "save", evidence: a.evidence as import("./current-process.ts").Evidence }
      : { ...input, action: type });
  } else {
    fields(a, type === "totals" ? ["type", "version", "totals"] : ["type", "version"]);
    let action: Baseline["action"];
    if (type === "totals") {
      fields(a.totals, ["cases", "people", "median", "method", "source", "measuredBy"]);
      action = { ...a.totals, type } as Baseline["action"];
    } else if (type === "record" || type === "approve" || type === "collect" || type === "sign" || type === "agree") {
      action = { type };
    } else throw new UsageError("Unknown process action");
    await writeBaseline(s, directory, person, { ...target, version: decodeVersion(a.version), action });
  }
  return { ok: true } as const;
}
