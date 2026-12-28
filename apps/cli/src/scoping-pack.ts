import { eq } from "drizzle-orm";
import { planList } from "./commands/plan.ts";
import type { Store } from "./db/store.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { type PackRecord, type packV2, writePackV2 } from "./pack-v2.ts";
import { scopingEdit } from "./scoping-guard.ts";
import { soloPerson, ioRouting, resolveActor, type StaffDirectory } from "./staff.ts";

type Target = { initiative: string; release: string };
type Link = { key: string; revision: number };
export type PackChange = { key: string } & (
  | { action: "check"; expected: string }
  | ({ action: "record"; expected: string | null; requirement: Link; criterion: Link } & Omit<PackRecord, "evidence">)
);
export type PackInput = Target & { workspace: "live" | "test" } & PackChange;
export const documentNotice = "This item links to a document and cannot be changed here.";

export async function readScopingPack(s: Store, directory: StaffDirectory, personId: number, target: Target,
  pack: Awaited<ReturnType<typeof packV2>> | null) {
  const { initiative, release } = target;
  const releaseId = initiative + "/" + release;
  const actor = await resolveActor(s, directory, { personId }, { releaseId });
  if (!actor || await smokeSubject(s, personId)) return null;
  const route = await ioRouting(s, directory);
  const io = [...route.io, ...route.deputyIo].includes(actor.email);
  const pm = actor.roles.includes("pm");
  if (!pm && !io) return null;
  if (!pack) return { available: false } as const;
  const { initiativeRelease: r, initiative: i } = s.t;
  const [row] = await s.q.select({ stage: r.stage, state: r.state, smoke: i.smoke_run_id }).from(r)
    .innerJoin(i, eq(i.key, r.initiative_key)).where(eq(r.id, releaseId));
  const editable = row?.smoke === null && row.stage === 3 && row.state === "active" && (await scopingEdit(s, releaseId)).editable;
  const plan = await planList(s, { initiative, release });
  const choices = (kind: string) => plan.filter(p => p.kind === kind)
    .map(({ key, title, revision, covers }) => ({ key, title, revision, covers }));
  const facts = [...pack.facts.claims, ...pack.facts.purposes];
  const link = ({ key, revision }: Link) => ({ key, revision });
  const solo = route.io.includes(actor.email) && await soloPerson(s, initiative) === actor.email;
  const items = pack.items.map(({ key, id, author, record, revision, review }) => {
    const { evidence, text, reviewer, fields, recipients, lawfulGround, staffRule } = record;
    const fact = facts.find(f => f.key === key)!;
    const reason = !io ? "Only a routed IO or deputy IO can check this item."
      : !editable ? "Checking requires active, unfrozen Scoping."
      : !fact.linksComplete ? "The linked requirement or test changed."
      : fact.ioChecked ? "Already checked."
      : !solo && author === "person:" + personId ? "You wrote this version, so another person must check it." : null;
    return { key, expected: id, revision, text, reviewer, fields, recipients, lawfulGround, staffRule,
      links: evidence.kind === "plan" ? { requirement: link(evidence.requirement), criterion: link(evidence.criterion) } : null,
      ...(review?.solo && { solo: true as const }), checked: fact.ioChecked, complete: fact.linksComplete, canCheck: !reason, reason };
  }).sort((a,b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
  return { available: true as const, items, io, editable, canRecord: editable && pm,
    nextClaim: "C-" + (pack.facts.claims.length + 1), nextPurpose: "P-" + (pack.facts.purposes.length + 1),
    requirements: choices("requirement"), tests: choices("criterion") };
}

function named(value: unknown, max = 300) {
  return typeof value === "string" && !!value.trim() && value.length <= max;
}
function list(values: string[]) {
  return Array.isArray(values) && values.length > 0 && values.length <= 20 &&
    values.every(v => named(v) && !/[\r\n]/.test(v));
}
function validLink(ref: Link) {
  return ref && Object.keys(ref).length === 2 && named(ref.key) && Number.isSafeInteger(ref.revision) && ref.revision > 0;
}

export async function saveScopingPack(s: Store, directory: StaffDirectory, personId: number, input: PackInput) {
  const keys = ["initiative", "release", "workspace", "key", "action", "expected"];
  if (input?.action === "record") keys.push("text", "fields", "recipients", "staffRule", "lawfulGround", "reviewer", "requirement", "criterion");
  if (!input || Object.keys(input).some(k => !keys.includes(k)) || !named(input.initiative) || !named(input.release) ||
    !named(input.key) || !/^(PRJ|TEST)-\d+$/.test(input.initiative) || !/^R\d+$/.test(input.release) ||
    !/^[CP]-[1-9]\d*$/.test(input.key) || (input.expected !== null && !named(input.expected))) throw new Error("Invalid pack target");
  if (input.action === "check" && named(input.expected)) return writePackV2(s, directory, personId, input);
  if (input.action !== "record" || !named(input.text, 2000) || !named(input.lawfulGround) || !named(input.reviewer) ||
    !list(input.fields) || !list(input.recipients) || !["SR-1","SR-2","SR-4","not_applicable"].includes(input.staffRule) ||
    !validLink(input.requirement) || !validLink(input.criterion)) throw new Error("Invalid pack fields");
  const { initiative, release, workspace, key, expected, text, lawfulGround, reviewer, fields, recipients, staffRule } = input;
  const releaseId = initiative + "/" + release;
  if (expected && !await smokeSubject(s, personId) && (await resolveActor(s, directory, { personId }, { releaseId }))?.roles.includes("pm")) {
    const r = s.t.packRevision;
    const [old] = await s.q.select().from(r).where(eq(r.id, expected));
    if (old?.release_id === releaseId && old.key === key && JSON.parse(old.record).evidence.kind === "document")
      throw new Error(documentNotice);
  }
  const rows = await planList(s, { initiative, release });
  function resolve({ key, revision }: Link, kind: string) {
    const row = rows.find(r => r.key === key && r.kind === kind);
    // An empty id fails linked() only after the writer checks access and the expected version.
    return { key, revision, id: row?.id ?? "" };
  }
  const record: PackRecord = { text, lawfulGround, reviewer, fields, recipients, staffRule, evidence: {
    kind: "plan", requirement: resolve(input.requirement, "requirement"), criterion: resolve(input.criterion, "criterion"),
  } };
  return writePackV2(s, directory, personId, { initiative, release, workspace, key, expected, action: "record", record });
}
