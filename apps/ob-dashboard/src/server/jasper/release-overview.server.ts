import { splitOwners } from "../../lib/owners.ts";
import { deadlinesFor } from "./check-deadlines.ts";
import type { Store } from "../../../../cli/src/db/store.ts";
import { intakeView, releaseWorkspace } from "../../../../cli/src/release-intake.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { checkActions } from "../../lib/check-actions.ts";
import { checkActors } from "./check-actors.ts";
import { scopingFor } from "./scoping-facts.ts";

type Session = { person: { staff: unknown; personId: number }; smoke: boolean };
const none = { kind: "none" } as const;

export async function releaseOverview(store: Store, session: Session | null, initiative: string, release: string, now = Date.now()) {
  if (!session?.person.staff) return none;
  const { person, smoke } = session;
  const workspace = await releaseWorkspace(store, initiative, release);
  if (!workspace) return none;
  const view = await intakeView(store, staffDirectoryFor(store), person.personId, initiative, release);
  if (view.kind !== "ok" || view.initiative.workspace !== workspace) return none;
  const result = await scopingFor(store, person, initiative, release, smoke ? undefined : person.personId);
  const scope = result.signedIn ? result.view : null;

  const today = new Date(now).toISOString().slice(0, 10);
  const open = scope?.questions.filter(question => question.open);
  const nextQuestions = open?.sort((a, b) =>
    Number(b.blocking) - Number(a.blocking)
    || Number(!a.due) - Number(!b.due)
    || (a.due ?? "").localeCompare(b.due ?? "")
    || a.key.localeCompare(b.key, "en", { numeric: true })
  ).slice(0, 5).map(({ key, title, blocking, owner, due }) => ({
    key, title, blocking, owner: owner ?? null, due: due ?? null, overdue: !!due && due < today,
  })) ?? null;

  const owners = new Map<string | null, { owner: string | null; open: number; blocking: number; overdue: number }>();
  for (const question of open ?? []) {
    const names = splitOwners(question.owner);
    for (const owner of names.length ? names : [null]) {
      const row = owners.get(owner) ?? { owner, open: 0, blocking: 0, overdue: 0 };
      row.open++;
      if (question.blocking) row.blocking++;
      if (question.due && question.due < today) row.overdue++;
      owners.set(owner, row);
    }
  }
  const questionOwners = [...owners.values()].sort((a, b) =>
    Number(!a.owner) - Number(!b.owner) || b.open - a.open || (a.owner ?? "").localeCompare(b.owner ?? "", "en"));

  const section = async (area: "intake" | "scoping", checks: typeof view.checks | undefined) => {
    if (!checks?.length) return null;
    const context = await checkActors(store, {
      initiative, release, workspace, area, smoke, checks, hold: area === "intake" && !!view.hold,
    });
    const waiting = checkActions(area, checks, context).rows.flatMap(({ check, action }) =>
      action ? [{ id: check.id, ...action, name: context.names?.[action.role] ?? null }] : []);
    return { passed: checks.length - waiting.length, total: checks.length, waiting };
  };

  const target = { initiative, release, workspace } as const;
  const intakeDates = await deadlinesFor(store, session, { ...target, area: "intake" }, view.checks, today);
  const scopeDates = scope && await deadlinesFor(store, session, { ...target, area: "scoping" }, scope.checks, today);
  const counts: { overdue?: number | null } = {
    overdue: intakeDates && scopeDates
      ? [...Object.values(intakeDates.rows), ...Object.values(scopeDates.rows)].filter(row => row.overdue).length
      : null,
  };
  const { stage, state, stage_entered_at } = view.release;
  const elapsed = now - Date.parse(stage_entered_at);
  return {
    kind: "ok", workspace, initiative, release: `R${view.release.seq}`, stage, state, stageName: view.stages[stage],
    title: view.initiative.title, business: view.initiative.business, requester: view.requester,
    sponsor: view.sponsor, hasStakeholders: view.hasStakeholders, version: view.request?.revision ?? null,
    overview: {
      ...counts,
      days: Number.isFinite(elapsed) ? Math.max(0, Math.floor(elapsed / 86400000)) : null,
      intake: await section("intake", view.checks),
      scoping: await section("scoping", scope?.checks),
      questions: open?.length ?? null,
      blocking: open?.filter(question => question.blocking).length ?? null,
      questionTotal: scope?.questions.length ?? null,
      nextQuestions,
      questionOwners,
      scope: scope?.scopeCounts ?? null,
    },
  } as const;
}
