import { and, desc, eq } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { resolveActor, type StaffDirectory } from "./staff.ts";

const fallbackFields = ["action", "level", "afterStepThree", "owner"] as const;
const incidentFields = [
  "responsibleParty", "io", "deputyIo", "operator", "contain", "preserveEvidence", "routeToIo", "noticeDecision",
] as const;
type Fallback = Record<typeof fallbackFields[number], string>;
type Incident = Record<typeof incidentFields[number], string>;

function decode<K extends string>(raw: string | undefined, fields: readonly K[]): Record<K, string> | null {
  if (raw === undefined) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== fields.length)
    return null;
  const plan = value as Record<K, unknown>;
  for (const field of fields) {
    const text = plan[field];
    if (!Object.hasOwn(plan, field) || typeof text !== "string" || !text || text.trim() !== text) return null;
  }
  return plan as Record<K, string>;
}

// Callers authorize the release. These facts depend on current appointments and are for live checks only.
export async function readScopingPlans(store: Store, releaseId: string, directory: StaffDirectory) {
  const t = store.t.scopingRecord;
  async function latest(kind: "fallback" | "incident") {
    const [row] = await store.q.select({ revision: t.revision, record: t.record }).from(t)
      .where(and(eq(t.release_id, releaseId), eq(t.kind, kind), eq(t.key, "plan")))
      .orderBy(desc(t.revision)).limit(1);
    return row;
  }
  const f = await latest("fallback");
  const i = await latest("incident");
  let fallback: Fallback | null = decode(f?.record, fallbackFields);
  const incident: Incident | null = decode(i?.record, incidentFields);
  if (fallback) {
    const actor = await resolveActor(store, directory, { email: fallback.owner }, { releaseId });
    if (actor?.email !== fallback.owner || !actor.roles.includes("fallback_owner")) fallback = null;
  }
  return {
    fallbackRevision: f?.revision ?? 0,
    incidentRevision: i?.revision ?? 0,
    fallback,
    incident,
    facts: {
      ...(fallback && { fallback: fallback.action, fallbackOwner: fallback.owner }),
      ...(incident && { incidentPlan: incident.contain }),
    },
  };
}
