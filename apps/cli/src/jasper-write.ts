import { writeChannel } from "./write-channel.ts";
import { nowIso } from "./db.ts";
import { asStore, type Store } from "./db/store.ts";
import { AppError, UsageError } from "./errors.ts";
import { screenInput } from "./held-input.ts";
import { checkContent, refusalMessage } from "./sensitive-check.ts";
import { mayDecide, ownsWrite, resolveActor, type StaffDecision, type StaffDirectory, type WRITE_OWNERS } from "./staff.ts";

export type WriteCaller = { personId: number; session?: false | undefined } | { by: string };
export type WriteStamp = { solo?: boolean; by: string; session: boolean; personId?: number; accountable?: string };
export type WriteSpec = {
  name: string;
  target: string | (() => Promise<string>);
  texts: object;
  /** Recheck and lock the target in the transaction recording a hold or refusal. */
  checkScreening?: (s: Store) => Promise<void>;
  identifier?: { value: string; fallback: string };
  decision?: StaffDecision;
  owner?: keyof typeof WRITE_OWNERS;
  releaseId?: string;
};

const planFields = new Set("initiative release kind key priority scope step covers test due owner title clear project resolution expect blocking scope_state".split(" "));
const capabilityFields = new Set("key by on name provider_kind provider state initiative release stage".split(" "));

function inspect(spec: WriteSpec) {
  const fields = spec.name.startsWith("capability.") ? capabilityFields
    : spec.name.startsWith("plan.") ? planFields : undefined;
  const findings: { text: string; field: string; result: ReturnType<typeof checkContent> }[] = [];
  function visit(field: string, value: unknown) {
    const pending = [value];
    while (pending.length) {
      const item = pending.pop();
      if (typeof item === "string" && item) {
        const result = checkContent(item);
        if (result.verdict !== "pass") findings.push({ text: item, field, result });
      } else if (item && typeof item === "object") {
        for (const child of Object.values(item).reverse()) pending.push(child);
      }
    }
  }
  if (spec.identifier) visit("id", spec.identifier.value);
  for (const [key, value] of Object.entries(spec.texts)) visit(fields?.has(key) ? key : "other", value);
  return findings;
}

export async function jasperWrite<T>(
  db: Parameters<typeof asStore>[0],
  deps: { directory?: StaffDirectory; now?: () => Date },
  caller: WriteCaller,
  spec: WriteSpec,
  save: (s: Store, stamp: WriteStamp) => Promise<T>,
): Promise<T> {
  let stamp: WriteStamp;
  if ("by" in caller) {
    if (spec.decision || spec.owner)
      throw new AppError(`${spec.name} is ${spec.decision ? "a decision" : "an owner write"} and needs a signed-in person`);
    stamp = { by: caller.by, session: false };
  } else {
    if (!deps.directory) throw new Error("Session writes require a staff directory");
    const actor = await resolveActor(db, deps.directory, caller, deps.now ? { ...spec, at: deps.now().toISOString() } : spec);
    if (!actor) throw new AppError("not an active staff member");
    const pmBudget = actor.discoveryPm && spec.name === "intake.budget" && spec.owner === "discovery_budget";
    const pmStart = actor.discoveryPm && spec.name === "intake.start_discovery" && spec.decision === "start_discovery";
    if (spec.owner && !pmBudget && !ownsWrite(actor, spec.owner)) throw new AppError("Write owner required");
    if (spec.decision && !pmStart && !mayDecide(actor, spec.decision)) throw new AppError("Decision role required");
    stamp = { by: `person:${caller.personId}`, personId: caller.personId, session: caller.session ?? true, accountable: actor.accountable };
  }

  const findings = inspect(spec);
  const refusal = findings.find(f => f.result.verdict === "refuse");
  // Never look up or echo a suspect identifier, even when another field wins.
  const target = typeof spec.target === "string" ? spec.target
    : spec.identifier && findings.some(f => f.field === "id") ? spec.identifier.fallback : await spec.target();
  const ids: string[] = [];
  for (const { text, field } of refusal ? [refusal] : findings) {
    const result = await screenInput(db, {
      text, by: stamp.by, target: `${target}:${field}`,
    }, spec.checkScreening);
    if (result.verdict === "refuse") throw new UsageError(refusalMessage(result.kind));
    if (result.verdict === "hold") ids.push(result.holdId);
  }
  if (ids.length) throw new AppError(`held for the information officer to review (hold ${ids.join(", ")}); nothing was saved`);

  return asStore(db).txn(spec.name, async s => {
    const result = await save(s, stamp);
    // Identical writes in one millisecond each need a stamp. recordEventFor deduplicates them.
    await s.q.insert(s.t.event).values({
      ts: deps.now?.().toISOString() ?? nowIso(), source: "jasper", type: "jasper.write", actor: stamp.by,
      payload: JSON.stringify({ write: spec.name, target, solo: stamp.solo, via: writeChannel.getStore(), session: stamp.session, person_id: stamp.personId, accountable: stamp.accountable }),
    });
    return result;
  });
}
