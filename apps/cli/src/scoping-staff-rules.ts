import { eq } from "drizzle-orm";
import { validDate } from "../../../platform/state-machine/src/release-checks.ts";
import type { Store } from "./db/store.ts";
import { hasOpenHold } from "./held-input.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { scopingEdit } from "./scoping-guard.ts";
import { soloPerson, ioRouting, resolveActor, type StaffDirectory } from "./staff.ts";
import { staffRuleDetail, writeStaffRecord, type Action } from "./staff-records.ts";

type Target = { initiative: string; release: string };
type Calendar = { now?: () => Date };
type Policy = Omit<Extract<Action, { action: "record" }>["policy"], "copies" | "ground">;
export type StaffRuleChange = { revision: number } & (
  | { rule: "SR-1"; action: "delete"; copy: number }
  | { rule: "SR-4"; action: "unused" | "approve" }
  | { rule: "SR-4"; action: "record"; policy: Policy }
  | { rule: "SR-4"; action: "date"; applicationEnd: string }
);
export type StaffRuleInput = Target & { workspace: "live" | "test" } & StaffRuleChange;

async function access(s: Store, directory: StaffDirectory, personId: number, releaseId: string) {
  const { initiative: i, initiativeRelease: r } = s.t;
  const [project] = await s.q.select({ smoke: i.smoke_run_id }).from(r)
    .innerJoin(i, eq(i.key, r.initiative_key)).where(eq(r.id, releaseId));
  if (project?.smoke !== null) return null;
  const actor = await resolveActor(s, directory, { personId }, { releaseId });
  if (!actor || await smokeSubject(s, personId)) return null;
  const route = await ioRouting(s, directory);
  const io = [...route.io, ...route.deputyIo].includes(actor.email);
  const pm = actor.roles.includes("pm");
  return pm || io ? { pm, io, direct: route.io.includes(actor.email), person: { personId, email: actor.email } } : null;
}

export async function readScopingStaffRules(s: Store, directory: StaffDirectory, personId: number, target: Target, calendar: Calendar = {}) {
  const id = target.initiative + "/" + target.release;
  const viewer = await access(s, directory, personId, id);
  if (!viewer) return null;
  const { pm, io, person } = viewer;
  const { editable } = await scopingEdit(s, id);
  const solo = viewer.direct && await soloPerson(s, target.initiative) === person.email;
  async function card(rule: "SR-1" | "SR-4") {
    const d = await staffRuleDetail(s, id, rule, person, calendar);
    const sample = rule === "SR-1";
    const blocked = !editable ? "Changes require active, unfrozen Scoping."
      : d.held ? "This rule is held for review."
      : d.contested || d.objection || d.retained ? "The IO must resolve the restriction first." : null;
    const missingDate = !sample && d.applicability === "used" && !d.applicationEnd;
    const recordReason = blocked ?? (sample ? "Use Current process." : !pm ? "Only the assigned PM can record this rule."
      : d.expired ? "This rule has expired." : null);
    const dateReason = recordReason ?? (d.applicationEnd ? "The date is already set." : !missingDate ? "Record a policy first." : null);
    const ioReason = blocked ?? (!io ? "Only the IO or deputy IO can do this." : null);
    const approveReason = ioReason ?? (sample ? "Use Current process." : !d.revision ? "The PM must record the rule first."
      : d.expired ? "This rule has expired." : d.approvedOn ? "Already approved."
      : d.own && !solo ? "You recorded this rule or set its date, so another person must approve it."
      : missingDate ? "The PM must set the application end date first." : null);
    const deletionReason = ioReason ?? (!sample || !d.expired || !d.copies.some(c => !c.deleted)
      ? "Only expired timing sample copies need confirmation." : null);
    const state = !d.revision ? "Not recorded" : d.completedOn ? "Deletion confirmed" : d.expired ? "Expired"
      : d.approvedOn ? "Approved" : missingDate ? "Waiting for PM" : "Waiting for IO";
    const next = blocked ?? (!d.revision ? "the PM records " + rule + (sample ? " in Current process." : ".")
      : d.completedOn ? "the IO has confirmed deletion."
      : d.expired ? sample ? "the IO confirms deletion of both copies." : "the PM cannot renew this rule here."
      : missingDate ? "the PM sets the application end date."
      : d.approvedOn ? "no further action for the PM or IO." : "the IO approves " + rule + ".");
    return { rule, ...(d.solo && { solo: true as const }), revision: d.revision, state, next, applicability: d.applicability, policy: d.policy,
      endsOn: d.endsOn, approvedOn: d.approvedOn, completedOn: d.completedOn, expired: d.expired,
      copies: d.copies.map(({ deleted }, index) => ({ number: index + 1, deleted })),
      canRecord: !recordReason, recordReason, canSetDate: !dateReason, dateReason,
      canApprove: !approveReason, approveReason, canConfirmDeletion: !deletionReason, deletionReason };
  }
  return { available: true as const, pm, io, sr1: await card("SR-1"), sr4: await card("SR-4") };
}

const fields = ["purpose", "reason", "readers", "notice", "access", "correction", "restriction"] as const;
function validate(input: StaffRuleInput) {
  const keys = ["initiative", "release", "workspace", "rule", "revision", "action"];
  if (input?.action === "record") keys.push("policy");
  if (input?.action === "date") keys.push("applicationEnd");
  if (input?.action === "delete") keys.push("copy");
  if (!input || Object.keys(input).some(k => !keys.includes(k)) ||
    typeof input.initiative !== "string" || !/^(PRJ|TEST)-\d+$/.test(input.initiative) ||
    typeof input.release !== "string" || !/^R\d+$/.test(input.release) ||
    !Number.isSafeInteger(input.revision) || input.revision < 0 ||
    (input.rule === "SR-1" ? input.action !== "delete" || ![1,2].includes(input.copy)
      : input.rule !== "SR-4" || !["record","date","approve","unused"].includes(input.action)))
    throw new Error("Invalid staff rule");
  if (input.action === "record" && (!input.policy || Object.keys(input.policy).length !== fields.length ||
    fields.some(k => typeof input.policy[k] !== "string" || !input.policy[k].trim() || input.policy[k].length > 500)))
    throw new Error("Invalid policy");
}

export async function saveScopingStaffRule(s: Store, directory: StaffDirectory, personId: number, request: StaffRuleInput, calendar: Calendar = {}) {
  const input = structuredClone(request);
  validate(input);
  const { initiative, release, workspace, rule, revision } = input;
  const id = initiative + "/" + release;
  const viewer = await access(s, directory, personId, id);
  const detail = viewer ? await staffRuleDetail(s, id, rule, viewer.person, calendar) : null;
  if (detail && revision !== detail.revision) throw new Error("Stale staff rule");
  const change: Action = input.action === "record" ? { action: "record", policy: {
    ...input.policy, ground: "s11(1)(f)", copies: detail?.copies.length ? detail.copies.map(c => c.id) : [crypto.randomUUID(), crypto.randomUUID()],
  }} : input.action === "delete" ? { action: "delete", copy: detail?.copies[input.copy - 1]?.id ?? "" }
    : input.action === "date" ? { action: "dates", dates: { applicationEnd: input.applicationEnd } }
    : { action: input.action };
  await writeStaffRecord(s, directory, { personId }, { initiative, release, workspace, rule, revision, ...change }, calendar, async tx => {
    if (!viewer || !(await scopingEdit(tx, id)).editable || await hasOpenHold(tx, "staff-record:" + id + ":" + rule))
      throw new Error("Restricted Scoping");
    if (input.action === "date") {
      if (detail?.applicationEnd) throw new Error("Date already set");
      if (detail?.applicability !== "used") throw new Error("Record policy first");
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(calendar.now?.() ?? new Date());
      if (typeof input.applicationEnd !== "string" || !validDate(input.applicationEnd) || input.applicationEnd <= today) throw new Error("Invalid end date");
    }
  });
}
