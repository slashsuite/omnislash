import { and, eq, inArray } from "../../../../cli/src/db/orm.ts";
import type { Store } from "../../../../cli/src/db/store.ts";
import { releaseWorkspace } from "../../../../cli/src/release-intake.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { checkActions, type CheckContext } from "../../lib/check-actions.ts";

type View = {
  initiative: string;
  release: string;
  workspace: "live" | "test";
  smoke: boolean;
  area: Parameters<typeof checkActions>[0];
  checks: Parameters<typeof checkActions>[1];
  hold?: boolean;
};

// Display only. Never infer a holder from grants, the viewer or another project.
export async function checkActors(s: Store, view: View, directory = staffDirectoryFor(s)): Promise<CheckContext> {
  const { initiative, release, workspace, area, checks } = view;
  if (await releaseWorkspace(s, initiative, release) !== workspace) return {};
  const { initiative: i, popiaItem: item } = s.t;
  const context: CheckContext = { hold: !!view.hold };
  if (checks.some(check => !check.pass && check.id === (area === "intake" ? "discovery" : "check-6"))) {
    // The check reports clearance gaps even before the PM records applicability.
    const items = await s.q.select({ discovery: item.discovery, applicable: item.applicable }).from(item)
      .where(and(eq(item.initiative, initiative), eq(item.release, release)));
    context.preparationMissing = items.some(row => (area === "scoping" || row.discovery) && row.applicable === null);
  }
  if (area === "intake") {
    const sponsor = await s.q.query.projectRole.findFirst({
      columns: { id: true },
      where: (role, { isNull }) => and(eq(role.initiative_key, initiative), eq(role.role, "sponsor"), isNull(role.ended_at)),
    });
    context.noSponsor = !sponsor;
  }
  if (view.smoke) return context;
  const [project] = await s.q.select({ smoke: i.smoke_run_id }).from(i).where(eq(i.key, initiative));
  if (project?.smoke !== null) return context;

  const { open } = checkActions(area, checks, context);
  const names = await actorNames(s, initiative, open, directory);
  return names ? { ...context, names } : context;
}

export async function primaryPmName(s: Store, initiative: string, directory = staffDirectoryFor(s)) {
  return (await actorNames(s, initiative, ["PM"], directory))?.PM ?? null;
}

/** Use the same verification and smoke exclusions as the release checks. */
export async function holderName(s: Store, initiative: string, role: string, directory = staffDirectoryFor(s)) {
  const { initiative: i } = s.t;
  const [project] = await s.q.select({ smoke: i.smoke_run_id }).from(i).where(eq(i.key, initiative));
  if (project?.smoke !== null) return null;
  const known = role as keyof NonNullable<CheckContext["names"]>;
  return (await actorNames(s, initiative, [known], directory))?.[known] ?? null;
}

async function actorNames(s: Store, initiative: string, open: ReturnType<typeof checkActions>["open"], directory: ReturnType<typeof staffDirectoryFor>) {
  const person = s.t.signinPerson;
  const names: NonNullable<CheckContext["names"]> = {};
  const company = await s.q.query.staffRole.findMany({
    columns: { role: true, email: true },
    where: (role, { isNull }) => and(isNull(role.ended_at), inArray(role.role, ["pm", "ceo", "io", "architect"])),
  });
  const assigned = await s.q.query.projectRole.findMany({
    columns: { role: true, email: true },
    where: (role, { isNull }) => and(isNull(role.ended_at), eq(role.initiative_key, initiative)),
  });
  const candidates = new Map<string, typeof open>();
  for (const role of new Set(open)) {
    if (role === "Requester" || role === "Evidence owner") continue;
    const source = role === "PM" || role === "Sponsor" || role === "Business owner" ? assigned : company;
    const holders = source.filter(row => row.role === role.toLowerCase().replace(" ", "_"));
    const email = holders[0]?.email;
    if (!email || holders.length !== 1) continue;
    if (role === "PM" && !company.some(row => row.role === "pm" && row.email === email)) continue;
    candidates.set(email, [...(candidates.get(email) ?? []), role]);
  }
  if (!candidates.size) return;
  const people = await s.q.select({ email: person.email, name: person.name }).from(person)
    .where(inArray(person.email, [...candidates.keys()]));
  await Promise.all([...candidates].map(async ([email, roles]) => {
    const matches = people.filter(row => row.email === email);
    const name = matches[0]?.name.trim();
    if (matches.length !== 1 || !name || !/^[\p{L}][\p{L}\p{M} .’'-]*$/u.test(name)) return;
    try {
      if (await directory.employment(email) === "active") for (const role of roles) names[role] = name;
    } catch {
      // Directory outages leave the role visible.
    }
  }));
  return names;
}
