import { eq } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { UsageError } from "./errors.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { fields } from "./person-intake.ts";
import { staffDirectoryFor } from "./staff-admin.ts";
import { setProjectSolo } from "./staff.ts";

export async function personSolo(s: Store, person: { personId: number }, body: Record<string, unknown>) {
  fields(body, body.mode === "on" ? ["ref", "mode", "email", "reason"] : ["ref", "mode", "reason"]);
  const { ref, mode, email, reason } = body;
  if (typeof ref !== "string" || !/^(PRJ|TEST)-\d+$/.test(ref) ||
      (mode !== "on" && mode !== "off") || typeof reason !== "string" || !reason.trim() ||
      (mode === "on" && (typeof email !== "string" || !email.trim())))
    throw new UsageError("Expected a project, on <email> or off, and a reason");
  const i = s.t.initiative;
  const [project] = await s.q.select().from(i).where(eq(i.key, ref));
  if (project?.smoke_run_id !== null || await smokeSubject(s, person.personId))
    throw new UsageError("Active staff and a Projects project required");
  await setProjectSolo(s, staffDirectoryFor(s), person, ref, mode === "on" ? String(email) : undefined, reason);
  return { ref, mode };
}
