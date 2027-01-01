import { eq } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { discoveryHistory, saveDiscovery } from "./discovery-decision.ts";
import { type Answer, validAnswer } from "./discovery-evidence.ts";
import { UsageError } from "./errors.ts";
import { reviewIntake, type ReviewAction } from "./intake-review.ts";
import { popiaView, reviewPopia, type PopiaAction } from "./popia-review.ts";
import { intakeView, releaseWorkspace } from "./release-intake.ts";
import { resolveReleaseId } from "./release-show.ts";
import { isRequestRef } from "./request-ref.ts";
import { staffDirectoryFor } from "./staff-admin.ts";

export function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some(k => !keys.includes(k)) || keys.some(k => !Object.hasOwn(value, k)))
    throw new UsageError("Unexpected or missing action field");
}

function revision(n: unknown): number {
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) throw new UsageError("Positive revision required");
  return n;
}

export function discoveryInput(value: unknown) {
  fields(value, ["revision", "version", "expected", "decision"]);
  const { version, expected, decision } = value;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0 ||
    typeof expected !== "string" || !expected.trim() || !validAnswer(decision as Answer))
    throw new UsageError("Invalid discovery decision or save controls");
  return { revision: revision(value.revision), version, expected, decision: decision as Answer };
}

export async function personTarget(s: Store, ref: unknown) {
  if (typeof ref !== "string" || !isRequestRef(ref)) throw new UsageError("Expected PRJ-n[/Rm] or TEST-n[/Rm]");
  const id = await resolveReleaseId(s, ref);
  const [initiative, release] = id.split("/") as [string, string];
  const workspace: "live" | "test" | null = await releaseWorkspace(s, initiative, release);
  if (!workspace) throw new UsageError("Unknown release " + id);
  return { initiative, release, workspace } as const;
}

export async function personIntake(s: Store, person: { personId: number }, body: Record<string, unknown>) {
  fields(body, ["ref", "action"]);
  const { ref, action: a } = body;
  const target = await personTarget(s, ref);
  const { initiative, release } = target;
  const id = initiative + "/" + release;
  const directory = staffDirectoryFor(s);
  const type = (a as { type?: unknown } | null)?.type;
  if (type === "discovery") {
    fields(a, ["type"]);
    return discoveryHistory(s, directory, person, target);
  }
  if (type === "intake" || type === "popia") {
    fields(a, ["type"]);
    if (type === "popia") return popiaView(s, directory, person.personId, target);
    const view = await intakeView(s, directory, person.personId, initiative, release);
    if (view.kind !== "ok") throw new UsageError(view.kind === "denied" ? "Active staff required" : "Release not found");
    return view;
  }
  const input = { ...target, revision: revision((a as { revision?: unknown } | null)?.revision) };
  const review = (action: ReviewAction) => reviewIntake(s, directory, person, { ...input, action });
  const popia = (action: PopiaAction) => reviewPopia(s, directory, person, { ...input, action });
  const base = ["type", "revision"];
  switch (type) {
    case "discovery-save": {
      fields(a, [...base, "version", "expected", "decision"]);
      const { type: _, ...data } = a;
      await saveDiscovery(s, directory, person, { ...target, ...discoveryInput(data) });
      break;
    }
    case "advance": {
      fields(a, base);
      const r = s.t.initiativeRelease;
      const [row] = await s.q.select({ stage: r.stage }).from(r).where(eq(r.id, id));
      if (row?.stage === 2) throw new UsageError("Use advance --version from Current process");
      if (row && row.stage > 2) throw new UsageError(`No command yet to advance stage ${row.stage}`);
      await review({ type: "start_discovery" });
      break;
    }
    case "send-back": case "reject": case "budget":
      fields(a, [...base, "text"]);
      if (typeof a.text !== "string") throw new UsageError("Invalid budget or reason");
      await review(type === "budget" ? { type, value: a.text } : { type: type === "reject" ? type : "send_back", reason: a.text });
      break;
    case "overlap-check":
      fields(a, [...base, "checkedOn", "dueOn"]);
      if (typeof a.checkedOn !== "string" || typeof a.dueOn !== "string") throw new UsageError("Dates required");
      await review({ type: "check", checkedOn: a.checkedOn, dueOn: a.dueOn });
      break;
    case "overlap-match":
      fields(a, [...base, "match"]);
      fields(a.match, ["checkId", "kind", "target", "note", "recordedOn"]);
      await review({ ...a.match, type: "match" } as ReviewAction);
      break;
    case "popia-mark": {
      fields(a, [...base, "ids"]);
      if (!Array.isArray(a.ids) || !a.ids.length) throw new UsageError("Discovery items required");
      const view = await popiaView(s, directory, person.personId, target);
      await popia({ type: "mark", ids: a.ids, revisions: Object.fromEntries(view.rows.map(row => [row.id, row.revision])) });
      break;
    }
    case "popia-record": case "popia-sign": case "popia-reopen": {
      fields(a, [...base, "id", "itemRevision", "value"]);
      if (typeof a.id !== "string") throw new UsageError("Item id required");
      const item = { id: a.id, revision: revision(a.itemRevision) };
      const value = a.value;
      if (type === "popia-record") {
        fields(value, ["applicable", "keep", "title", "note", "reason"]);
        await popia({ ...value, ...item, type: "record" } as PopiaAction);
      } else if (type === "popia-sign") {
        if (value !== "cleared" && value !== "not_applicable" && value !== "adverse") throw new UsageError("Invalid POPIA decision");
        await popia({ ...item, type: "sign", decision: value });
      } else {
        if (typeof value !== "string") throw new UsageError("Reason required");
        await popia({ ...item, type: "reopen", reason: value });
      }
      break;
    }
    default: throw new UsageError("Unknown Intake action");
  }
  return { ok: true } as const;
}
