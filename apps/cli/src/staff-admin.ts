import { isNull } from "drizzle-orm";
import { nowIso } from "./db.ts";
import { asStore } from "./db/store.ts";
import { UsageError } from "./errors.ts";
import { settingFor } from "./settings.ts";
import {
  appointGrant,
  assignProjectRole,
  bootstrapCeo,
  current,
  endCompanyRole,
  endProjectRole,
  resolveActor,
  revokeGrant,
  setCompanyRole,
  type StaffDecision,
  type StaffDirectory,
} from "./staff.ts";

type Db = Parameters<typeof settingFor>[0];
type Input = Record<string, unknown>;
type Company = Parameters<typeof setCompanyRole>[3];
type Project = Parameters<typeof assignProjectRole>[4];

export function domainDirectory(domain: string): StaffDirectory {
  const suffix = "@" + domain.toLowerCase();
  return {
    async employment(email) {
      return domain && email.trim().toLowerCase().endsWith(suffix) ? "active" : "unknown";
    },
  };
}

export function staffDirectoryFor(db: Db): StaffDirectory {
  return {
    async employment(email) {
      return domainDirectory(await settingFor(db, "jasper_signin_domain")).employment(email);
    },
  };
}

function required(input: Input, key: string) {
  const value = input[key];
  if (typeof value !== "string" || !value.trim()) throw new UsageError(`${key} must be a non-empty string`);
  return value;
}

function optional(input: Input, key: string) {
  return input[key] === undefined ? undefined : required(input, key);
}

async function staffList(db: Db) {
  const s = asStore(db);
  const { staffRole, projectRole, staffGrant } = s.t;
  const roles = await s.q.select().from(staffRole).where(isNull(staffRole.ended_at)).orderBy(staffRole.id);
  const projectRoles = await s.q
    .select()
    .from(projectRole)
    .where(isNull(projectRole.ended_at))
    .orderBy(projectRole.id);
  const grants = await s.q.select().from(staffGrant).orderBy(staffGrant.id);
  const at = nowIso();
  return { roles, projectRoles, grants: grants.filter((g) => current(g, at)) };
}

export function grantId(raw: string | number) {
  const id = Number(raw);
  if ((typeof raw === "string" && !/^\d+$/.test(raw)) || !Number.isSafeInteger(id) || id < 1)
    throw new UsageError("A positive integer grant id is required");
  return id;
}

export function staffAdmin(db: Db) {
  const d = staffDirectoryFor(db);
  return {
    list: () => staffList(db),
    resolve(input: Partial<Record<"email" | "releaseId" | "decision" | "madeBy", string | undefined>>) {
      const releaseId = optional(input, "releaseId"),
        decision = optional(input, "decision"),
        madeBy = optional(input, "madeBy");
      return resolveActor(
        db,
        d,
        { email: required(input, "email") },
        {
          ...(releaseId && { releaseId }),
          ...(decision && { decision: decision as StaffDecision }),
          ...(madeBy && { madeBy }),
        },
      );
    },
    bootstrapCeo(input: Input) {
      return bootstrapCeo(db, d, required(input, "email"));
    },
    setRole(input: Input) {
      return setCompanyRole(
        db,
        d,
        required(input, "by"),
        required(input, "role") as Company,
        required(input, "email"),
      );
    },
    endRole(input: Input) {
      return endCompanyRole(
        db,
        d,
        required(input, "by"),
        required(input, "role") as Company,
        required(input, "email"),
      );
    },
    assign(key: string, input: Input) {
      return assignProjectRole(
        db,
        d,
        required(input, "by"),
        required({ key }, "key"),
        required(input, "role") as Project,
        required(input, "email"),
      );
    },
    unassign(key: string, input: Input) {
      return endProjectRole(
        db,
        d,
        required(input, "by"),
        required({ key }, "key"),
        required(input, "role") as Project,
      );
    },
    grant(input: Input) {
      const by = required(input, "by"),
        grantee = required(input, "grantee"),
        kind = required(input, "kind");
      const { decisions } = input;
      if (decisions !== undefined && (!Array.isArray(decisions) || decisions.some((v) => typeof v !== "string")))
        throw new UsageError("decisions must be an array of strings");
      const absenceReason = optional(input, "absenceReason");
      const role = optional(input, "role"),
        endsAt = optional(input, "endsAt");
      if (kind !== "deputy" && (role || decisions || absenceReason))
        throw new UsageError("Only a project deputy takes role, decisions or absenceReason");
      if (kind === "deputy_io") {
        if (input.releaseId !== undefined) throw new UsageError("A deputy IO cannot be limited to a release.");
        return appointGrant(db, d, by, { kind, grantee, endsAt: required(input, "endsAt") });
      }
      const releaseId = required(input, "releaseId");
      if (kind === "deputy") {
        if (!role || !endsAt || !decisions) throw new UsageError("A deputy needs role, endsAt and decisions");
        return appointGrant(db, d, by, {
          kind,
          grantee,
          releaseId,
          role: role as Project,
          endsAt,
          decisions,
          ...(absenceReason && { absenceReason }),
        });
      }
      if (kind !== "tester" && kind !== "pilot_user" && kind !== "fallback_owner")
        throw new UsageError("A known grant kind is required.");
      if (endsAt) throw new UsageError("Only deputy grants take endsAt");
      return appointGrant(db, d, by, { kind, grantee, releaseId });
    },
    revoke(raw: string | number, input: Input) {
      const id = grantId(raw);
      return revokeGrant(db, d, required(input, "by"), id, required(input, "reason"));
    },
  };
}
