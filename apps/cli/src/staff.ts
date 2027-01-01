/** Staff authority only. Escalation dates and notices, intake sponsor proposals,
 * the real directory, CLI, routes, dashboard and caller wiring live outside this module.
 * The injected clock dates writes and evaluates grant windows. Employment, roles
 * and release state always come from current records. */
import type { Database } from "bun:sqlite";
import { and, eq, isNull, sql } from "drizzle-orm";
import { FLOW_ACTORS, type Role } from "../../../platform/state-machine/src/release-flow.ts";
import { nowIso } from "./db.ts";
import { asStore, type Store } from "./db/store.ts";
import { UsageError } from "./errors.ts";
import { screenInput } from "./held-input.ts";
import { checkContent, refusalMessage } from "./sensitive-check.ts";
import { recordEventFor } from "./events.ts";

type Db = Database | Store;
export type StaffDirectory = { employment(email: string): Promise<"active" | "suspended" | "unknown"> };
const company = ["ceo", "io", "pm", "architect", "steering_chair", "steering_recorder", "on_call"] as const;
type Company = (typeof company)[number];
const assigners = {
  sponsor: ["ceo"],
  business_owner: ["sponsor"],
  pm: ["sponsor", "ceo"],
  process_owner: ["business_owner"],
  data_owner: ["business_owner"],
} as const;
type Project = keyof typeof assigners;
const participants = ["tester", "pilot_user", "fallback_owner"] as const;
type Participant = (typeof participants)[number];
type Authority = Role | Company | Participant | "project_deputy";
type Actor = {
  email: string;
  session: boolean;
  discoveryPm?: true;
  companyRoles: Company[];
  roles: Authority[];
  deputy?: { grantId: number; holder: string; role: Project };
  accountable: string;
};
export const IO_DECISIONS = [
  "sign_popia_item",
  "approve_staff_record_rule",
  "check_pack_v2_item",
  "sign_pack_v2",
  "clear_pack_v3",
  "link_vendor_contract_evidence",
  "incident_notice",
  "staff_record_expiry",
  "release_held_input",
  "purge_held_input",
] as const;
export const WRITE_OWNERS = {
  record_pack_v2: ["pm"],
  record_product_privacy: ["pm"],
  record_scoping_cost: ["architect"],
  record_scoping_conditions: ["pm"],
  record_evidence_owner: ["pm"],
  record_scoping_plan: ["pm"],
  discovery_budget: ["sponsor"],
  consumer_commitment: ["business_owner"],
  link_vendor_contract_evidence: ["io", "deputy_io"],
  fallback_rehearsal_evidence: ["fallback_owner"],
  record_reconciliation: ["pm"],
  record_overlap: ["pm"],
  record_popia: ["pm"],
  edit_process: ["pm"],
  validate_process: ["process_owner"],
  validate_map: ["data_owner"],
  sign_reconciliation: ["business_owner"],
  define_measure: ["pm"],
  set_measure_limits: ["business_owner"],
  sign_measure_pm: ["pm"],
  sign_measure_owner: ["business_owner"],
  inconclusive_extension: ["sponsor"],
  change_request_funding: ["sponsor"],
  acceptance_result: ["business_owner", "tester"],
} satisfies Record<string, Authority[]>;
export function ownsWrite(actor: Pick<Actor, "roles">, write: keyof typeof WRITE_OWNERS) {
  return WRITE_OWNERS[write].some((role) => actor.roles.includes(role));
}
const assignments = Object.fromEntries(
  Object.entries(assigners).map(([role, by]) => [`assign_${role}`, [...by]]),
) as Record<`assign_${Project}`, string[]>;
const staffDecisions = {
  ...assignments,
  appoint_deputy: Object.keys(assigners),
  appoint_deputy_io: ["io"],
  appoint_tester: ["business_owner"],
  appoint_pilot_user: ["business_owner"],
  appoint_fallback_owner: ["business_owner"],
};
const decisions = { ...FLOW_ACTORS, ...staffDecisions, ...WRITE_OWNERS };
export type StaffDecision = keyof typeof decisions | (typeof IO_DECISIONS)[number];
export function mayDecide(actor: Pick<Actor, "roles">, decision: StaffDecision) {
  if (IO_DECISIONS.some(name => name === decision))
    return actor.roles.includes("io") || actor.roles.includes("deputy_io");
  const roles: readonly string[] = decisions[decision as keyof typeof decisions];
  return actor.roles.some(role => roles.includes(role));
}
export const ROLE_DECISIONS = Object.fromEntries(
  Object.keys(assigners).map((role) => [
    role,
    Object.entries(decisions)
      .filter(([, roles]) => (roles as string[]).includes(role))
      .map(([name]) => name),
  ]),
) as Record<Project, string[]>;

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new UsageError(message);
}
function normalize(email: string) {
  return email.trim().toLowerCase();
}
function timestamp(at: string) {
  check(Number.isFinite(Date.parse(at)), "Staff dates must be valid timestamps.");
  return new Date(at).toISOString();
}
async function employed(d: StaffDirectory, raw: string) {
  const email = normalize(raw);
  check(email && (await d.employment(email)) === "active", "Staff assignments require active employment.");
  return email;
}
async function companyRoles(s: Store, email: string) {
  const t = s.t.staffRole;
  return (
    await s.q
      .select()
      .from(t)
      .where(and(eq(t.email, email), isNull(t.ended_at)))
  ).map((r) => r.role as Company);
}
async function projectRoles(s: Store, key: string) {
  const t = s.t.projectRole;
  return s.q
    .select()
    .from(t)
    .where(and(eq(t.initiative_key, key), isNull(t.ended_at)));
}
async function release(s: Store, id: string) {
  const t = s.t.initiativeRelease;
  const [row] = await s.q.select().from(t).where(eq(t.id, id));
  check(row, "A known release is required.");
  return row;
}
type GrantRow = Store["t"]["staffGrant"]["$inferSelect"];
export function current(g: GrantRow, at: string) {
  return (!g.revoked_at || g.revoked_at > at) && g.appointed_at <= at && (!g.ends_at || g.ends_at > at);
}
async function grants(s: Store, email: string, at: string) {
  const t = s.t.staffGrant;
  return (await s.q.select().from(t).where(eq(t.grantee, email))).filter((g) => current(g, at));
}
async function covered(s: Store, g: GrantRow, rows: Awaited<ReturnType<typeof projectRoles>>) {
  const row = rows.find((r) => r.id === g.holder_role_id);
  if (!row || (row.role === "pm" && !(await companyRoles(s, row.email)).includes("pm"))) return;
  return { grantId: g.id, holder: row.email, role: row.role as Project };
}
type Context = { releaseId?: string; decision?: StaffDecision; madeBy?: string; at?: string };
export async function resolveActor(
  db: Db,
  d: StaffDirectory,
  who: { personId: number } | { email: string },
  ctx: Context = {},
): Promise<Actor | null> {
  const s = asStore(db),
    p = s.t.signinPerson;
  const raw = "email" in who ? who.email : (await s.q.select().from(p).where(eq(p.id, who.personId)))[0]?.email;
  if (!raw) return null;
  const email = normalize(raw);
  if (!email || (await d.employment(email)) !== "active") return null;
  const at = timestamp(ctx.at ?? nowIso());
  const companyList = await companyRoles(s, email);
  const roles = new Set<Authority>(companyList.filter((r) => r !== "pm"));
  const rel = ctx.releaseId === undefined ? undefined : await release(s, ctx.releaseId);
  const rows = rel ? await projectRoles(s, rel.initiative_key) : [];
  for (const row of rows)
    if (row.email === email && (row.role !== "pm" || companyList.includes("pm"))) roles.add(row.role as Project);
  // Evaluate direct assignments before grants add any deputy roles.
  const discoveryPm = "personId" in who && roles.has("pm") && !rows.some(row => row.role === "sponsor");
  let deputy: Actor["deputy"];
  const own = normalize(ctx.madeBy ?? "") === email;
  for (const g of await grants(s, email, at)) {
    if (g.kind === "deputy_io") {
      if (!own) roles.add("deputy_io");
      continue;
    }
    if (!rel || rel.state === "closed" || rel.id !== g.release_id) continue;
    if (g.kind !== "deputy") {
      roles.add(g.kind as Participant);
      continue;
    }
    if (own || !ctx.decision || !JSON.parse(g.decisions!).includes(ctx.decision)) continue;
    const match = await covered(s, g, rows);
    if (match) {
      deputy = match;
      roles.add(match.role);
      roles.add("project_deputy");
    }
  }
  return {
    email,
    session: "personId" in who,
    companyRoles: companyList,
    roles: [...roles],
    ...(discoveryPm && !deputy && { discoveryPm: true as const }),
    ...(deputy ? { deputy } : {}),
    accountable: deputy?.holder ?? email,
  };
}

export async function ioRouting(db: Db, d: StaffDirectory, at = nowIso()) {
  const s = asStore(db),
    r = s.t.staffRole,
    g = s.t.staffGrant;
  const people = new Set(
    (
      await s.q
        .select()
        .from(r)
        .where(and(eq(r.role, "io"), isNull(r.ended_at)))
    ).map((row) => row.email),
  );
  for (const row of await s.q.select().from(g).where(eq(g.kind, "deputy_io")))
    if (current(row, timestamp(at))) people.add(row.grantee);
  const io: string[] = [],
    deputyIo: string[] = [];
  for (const email of people) {
    const actor = await resolveActor(s, d, { email }, { at });
    if (actor?.roles.includes("io")) io.push(email);
    if (actor?.roles.includes("deputy_io")) deputyIo.push(email);
  }
  return { io, deputyIo };
}

// Serialize even the absence of a sponsor with assignment inserts.
export async function lockStaff(s: Store) {
  if (s.kind === "postgres")
    await s.q
      .select({ lock: sql`pg_advisory_xact_lock(hashtext('staff'))` })
      .from(sql`(values (1)) as singleton(n)`);
}

function write<T>(
  db: Db,
  d: StaffDirectory,
  by: string,
  at: string | undefined,
  type: string,
  change: (s: Store, actor: Actor, ts: string) => Promise<T>,
) {
  return asStore(db).txn(type, async (s) => {
    await lockStaff(s);
    const ts = timestamp(at ?? nowIso());
    const actor = await resolveActor(s, d, { email: by }, { at: ts });
    check(actor, "The person acting must have active employment.");
    const payload = await change(s, actor, ts);
    await recordEventFor(s, { ts, source: "staff", type, actor: actor.email, payload });
    return payload;
  });
}
async function addRole(s: Store, email: string, role: Company, set_by: string, set_at: string) {
  const [row] = await s.q.insert(s.t.staffRole).values({ email, role, set_by, set_at }).returning();
  return row!;
}
export function bootstrapCeo(db: Db, d: StaffDirectory, email: string, at?: string) {
  return write(db, d, email, at, "staff.ceo_bootstrapped", async (s, a, ts) => {
    const t = s.t.staffRole;
    check(
      !(await s.q.select().from(t).where(eq(t.role, "ceo")).limit(1)).length,
      "The first CEO can be appointed only once.",
    );
    return addRole(s, a.email, "ceo", a.email, ts);
  });
}
export function setCompanyRole(db: Db, d: StaffDirectory, by: string, role: Company, email: string, at?: string) {
  return write(db, d, by, at, "staff.company_role_set", async (s, a, ts) => {
    check(a.roles.includes("ceo"), "Only the CEO can set company roles.");
    check(company.includes(role), "A known company role is required.");
    const target = await employed(d, email);
    check(!(await companyRoles(s, target)).includes(role), "This company role is already active.");
    return addRole(s, target, role, a.email, ts);
  });
}
export function endCompanyRole(db: Db, d: StaffDirectory, by: string, role: Company, email: string, at?: string) {
  return write(db, d, by, at, "staff.company_role_ended", async (s, a, ts) => {
    check(a.roles.includes("ceo"), "Only the CEO can end company roles.");
    const t = s.t.staffRole;
    const rows = await s.q
      .select()
      .from(t)
      .where(and(eq(t.role, role), isNull(t.ended_at)));
    const row = rows.find((r) => r.email === normalize(email));
    check(row, "Only an active company role can end.");
    check(role !== "ceo" || rows.length > 1, "The last CEO cannot be removed.");
    return (await s.q.update(t).set({ ended_at: ts, ended_by: a.email }).where(eq(t.id, row.id)).returning())[0]!;
  });
}
export async function soloPerson(s: Store, key: string) {
  const t = s.t.projectSolo;
  const [row] = await s.q.select().from(t).where(and(eq(t.initiative_key, key), isNull(t.ended_at)));
  return row?.person;
}

async function endSolo(s: Store, key: string, actor: string, ts: string, reason: string) {
  const t = s.t.projectSolo;
  const [row] = await s.q.update(t).set({ ended_at: ts, ended_by: actor, end_reason: reason })
    .where(and(eq(t.initiative_key, key), isNull(t.ended_at))).returning();
  if (row) await recordEventFor(s, { ts, source: "staff", type: "staff.solo_ended", actor, payload: row });
  return row;
}

export async function setProjectSolo(db: Store, d: StaffDirectory, who: { personId: number }, key: string,
  email: string | undefined, reason: string) {
  async function requireCeo(s: Store) {
    await lockStaff(s);
    const actor = await resolveActor(s, d, who);
    check(actor && actor.companyRoles.includes("ceo"), "Only an active CEO can change solo mode.");
    return actor;
  }
  check(reason.trim(), "Give a reason for changing solo mode.");
  if (checkContent(reason).verdict !== "pass") {
    const finding = await screenInput(db, {
      text: reason, target: "project-solo:" + key + ":reason", by: "person:" + who.personId,
    }, async s => { await requireCeo(s); });
    if (finding.verdict === "refuse") throw new UsageError(refusalMessage(finding.kind));
    if (finding.verdict === "hold") throw new UsageError("Reason held for IO review. Solo mode has not changed.");
  }
  return db.txn("project solo", async s => {
    const actor = await requireCeo(s);
    const ts = nowIso();
    if (email === undefined) {
      check(await endSolo(s, key, actor.email, ts, reason.trim()), "Solo mode is already off.");
      return;
    }
    const person = await employed(d, email);
    const roles = await projectRoles(s, key);
    check((await companyRoles(s, person)).includes("pm") &&
      Object.keys(assigners).every(role => roles.some(r => r.role === role && r.email === person)),
      "The named person must hold all five project roles.");
    check(!await soloPerson(s, key), "Solo mode is already on.");
    const payload = { id: crypto.randomUUID(), initiative_key: key, person, enabled_by: actor.email,
      enabled_at: ts, reason: reason.trim() };
    await s.q.insert(s.t.projectSolo).values(payload);
    await recordEventFor(s, { ts, source: "staff", type: "staff.solo_enabled", actor: actor.email, payload });
  });
}

function changeProject(
  db: Db,
  d: StaffDirectory,
  by: string,
  key: string,
  role: Project,
  email: string | undefined,
  at?: string,
) {
  return write(
    db,
    d,
    by,
    at,
    email === undefined ? "staff.project_role_ended" : "staff.project_role_assigned",
    async (s, a, ts) => {
      check(Object.hasOwn(assigners, role), "A known project role is required.");
      const rows = await projectRoles(s, key),
        required = assigners[role],
        t = s.t.projectRole;
      check(
        required.some((authority) =>
          authority === "ceo"
            ? a.companyRoles.includes("ceo")
            : rows.some((r) => r.role === authority && r.email === a.email),
        ),
        `Only the ${required.join(" or the ")} may change the ${role}.`,
      );
      const old = rows.find((r) => r.role === role);
      if (old) {
        await endSolo(s, key, a.email, ts, "Project role changed: " + role);
        const [ended] = await s.q
          .update(t)
          .set({ ended_by: a.email, ended_at: ts })
          .where(eq(t.id, old.id))
          .returning();
        if (email === undefined) return ended!;
      }
      check(email !== undefined, "Only an active project role can end.");
      const target = await employed(d, email);
      check(
        role !== "pm" || (await companyRoles(s, target)).includes("pm"),
        "The project PM must hold the company PM role.",
      );
      return (
        await s.q
          .insert(t)
          .values({ initiative_key: key, role, email: target, assigned_by: a.email, assigned_at: ts })
          .returning()
      )[0]!;
    },
  );
}
export function assignProjectRole(
  db: Db,
  d: StaffDirectory,
  by: string,
  key: string,
  role: Project,
  email: string,
  at?: string,
) {
  return changeProject(db, d, by, key, role, email, at);
}
export function endProjectRole(db: Db, d: StaffDirectory, by: string, key: string, role: Project, at?: string) {
  return changeProject(db, d, by, key, role, undefined, at);
}

type Grant = { grantee: string } & (
  | { kind: "deputy_io"; endsAt: string; releaseId?: never }
  | { kind: Participant; releaseId: string }
  | {
      kind: "deputy";
      releaseId: string;
      role: Project;
      decisions: readonly StaffDecision[];
      madeBy?: Partial<Record<StaffDecision, string>>;
      absenceReason?: string;
      endsAt: string;
    }
);
function requireAppointer(
  a: Actor,
  kind: string,
  rows: Awaited<ReturnType<typeof projectRoles>>,
  role?: string | null,
) {
  if (kind === "deputy_io") check(a.companyRoles.includes("io"), "Only the IO may appoint a deputy IO.");
  else if (kind === "deputy")
    check(
      rows.some((r) => r.email === a.email && (r.role === role || r.role === "sponsor")),
      "Only the holder or sponsor may appoint a project deputy.",
    );
  else
    check(
      rows.some((r) => r.email === a.email && r.role === "business_owner"),
      "Only the business owner may appoint release participants.",
    );
}
export function appointGrant(db: Db, d: StaffDirectory, by: string, grant: Grant, at?: string) {
  return write(db, d, by, at, "staff.grant_appointed", async (s, a, ts) => {
    const { kind, releaseId } = grant;
    const grantee = await employed(d, grant.grantee);
    const base = { kind, grantee, appointed_at: ts, appointed_by: a.email };
    const values: typeof s.t.staffGrant.$inferInsert = { ...base };
    if (kind === "deputy" || kind === "deputy_io") {
      check(grant.endsAt && timestamp(grant.endsAt) > ts, "A deputy appointment must end after it starts.");
      values.ends_at = timestamp(grant.endsAt);
      check(a.email !== grantee, "You cannot appoint yourself as deputy.");
    }
    if (kind === "deputy_io") {
      check(releaseId === undefined, "A deputy IO cannot be limited to a release.");
      requireAppointer(a, kind, []);
    } else {
      const rel = await release(s, releaseId);
      check(rel.state !== "closed", "Grants require an open release.");
      values.release_id = rel.id;
      const rows = await projectRoles(s, rel.initiative_key);
      requireAppointer(a, kind, rows, kind === "deputy" ? grant.role : null);
      if (kind === "deputy") {
        const { role, decisions, absenceReason } = grant;
        const holder = rows.find((r) => r.role === role);
        check(
          holder && (role !== "pm" || (await companyRoles(s, holder.email)).includes("pm")),
          "A deputy requires an active role holder.",
        );
        check(holder.email !== grantee, "A holder cannot be their own deputy.");
        check(holder.email === a.email || absenceReason?.trim(), "A sponsor must give an absence reason.");
        check(decisions?.length, "A deputy needs at least one decision.");
        for (const name of decisions) {
          check(
            !name.startsWith("assign_") && !name.startsWith("appoint_") && ROLE_DECISIONS[role].includes(name),
            `The ${role} cannot delegate ${name}.`,
          );
          check(normalize(grant.madeBy?.[name] ?? "") !== grantee, "A deputy cannot approve their own item.");
        }
        for (const other of await grants(s, grantee, ts)) {
          if (
            other.kind === "deputy" &&
            other.release_id === rel.id &&
            decisions.some((name) => JSON.parse(other.decisions!).includes(name)) &&
            (await covered(s, other, rows))
          )
            throw new UsageError("Deputy decisions cannot overlap on a release.");
        }
        Object.assign(values, {
          role,
          decisions: JSON.stringify(decisions),
          holder: holder.email,
          holder_role_id: holder.id,
          absence_reason: absenceReason?.trim() || null,
        });
      } else check(participants.includes(kind), "A known grant kind is required.");
    }
    return (await s.q.insert(s.t.staffGrant).values(values).returning())[0]!;
  });
}
export function revokeGrant(db: Db, d: StaffDirectory, by: string, grantId: number, reason: string, at?: string) {
  return write(db, d, by, at, "staff.grant_revoked", async (s, a, ts) => {
    const t = s.t.staffGrant;
    const [g] = await s.q.select().from(t).where(eq(t.id, grantId));
    check(g && !g.revoked_at, "Only an unrevoked grant may be revoked.");
    check(reason.trim(), "Revocation requires a reason.");
    if (a.email !== g.grantee) {
      const rows = g.release_id ? await projectRoles(s, (await release(s, g.release_id)).initiative_key) : [];
      requireAppointer(a, g.kind, rows, g.role);
    }
    return (
      await s.q
        .update(t)
        .set({ revoked_at: ts, revoked_by: a.email, revoke_reason: reason.trim() })
        .where(eq(t.id, grantId))
        .returning()
    )[0]!;
  });
}

// Report assignments even if the directory cannot currently verify employment.
export async function releaseRoles(s: Store, key: string, requester: string | null) {
  const roles: Record<Role, string[]> = {
    requester: requester ? [requester] : [], sponsor: [], pm: [], business_owner: [], process_owner: [],
    data_owner: [], architect: [], io: [], deputy_io: [], steering_chair: [], steering_recorder: [],
  };
  const { staffRole: staff, staffGrant: grant } = s.t;
  for (const row of await projectRoles(s, key)) roles[row.role as Project].push(row.email);
  for (const { role, email } of await s.q.select().from(staff).where(isNull(staff.ended_at))) {
    if (role === "io" || role === "architect" || role === "steering_chair" || role === "steering_recorder")
      roles[role].push(email);
  }
  const at = nowIso();
  for (const row of await s.q.select().from(grant).where(eq(grant.kind, "deputy_io")))
    if (current(row, at)) roles.deputy_io.push(row.grantee);
  for (const holders of Object.values(roles)) holders.sort();
  return roles;
}
