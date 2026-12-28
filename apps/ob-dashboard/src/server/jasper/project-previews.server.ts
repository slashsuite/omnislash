import { NOT_RECORDED } from "../../../../cli/src/release-facts.ts";
import type { Store } from "../../../../cli/src/db/store.ts";
import { intakeView, releaseWorkspace } from "../../../../cli/src/release-intake.ts";
import { releaseRegister } from "../../../../cli/src/releases.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { scopingFor } from "./scoping-facts.ts";

type Session = { person: { personId: number; staff: unknown }; smoke: boolean };
type Workspace = "live" | "test";

export async function projectPreview(store: Store, session: Session, initiative: string, release: string, expected?: Workspace) {
  if (!session.person.staff) return null;
  const workspace = await releaseWorkspace(store, initiative, release);
  if (!workspace || (expected && workspace !== expected)) return null;
  const { person } = session;
  const view = await intakeView(store, staffDirectoryFor(store), person.personId, initiative, release);
  if (view.kind !== "ok" || view.initiative.workspace !== workspace) return null;
  const { stage, state } = view.release;
  const header = { id: view.release.id, workspace, stage, state, stageName: view.stages[stage] };
  if (session.smoke || view.initiative.smoke_run_id !== null || stage > 3 || state !== "active")
    return { ...header, checks: null };
  const scope = await scopingFor(store, person, initiative, release, person.personId);
  if (!scope.signedIn || !scope.view?.checks.length) return null;
  const { questions, risks, checks } = scope.view;
  return { ...header, checks: checks.map(({ id, label, pass, gaps }) => ({
    label, pass, recorded: !gaps.includes(NOT_RECORDED),
    empty: id === "check-1" && pass && !questions.length && !risks.length,
  })) };
}

type Link = { id: string; title: string };
export async function nearGate(store: Store, session: Session, workspace: Workspace, read = projectPreview) {
  const links: Link[] = [];
  let unavailable = false;
  if (session.smoke || !session.person.staff) return { links, unavailable };
  try {
    const { rows: candidates } = await releaseRegister(store, { workspace, state: "active", stage: 3 });
    const ordered: Link[] = [];
    let next = 0, found = 0;
    async function worker() {
      while (next < candidates.length && found < 5) {
        const index = next++;
        const { id, title, initiative_key } = candidates[index]!;
        try {
          const preview = await read(store, session, initiative_key, id.split("/")[1]!, workspace);
          if (!preview?.checks || preview.stage !== 3) unavailable = true;
          else if (preview.checks.filter(check => !check.pass).length <= 1) {
            ordered[index] = { id, title };
            found++;
          }
        } catch {
          unavailable = true;
        }
      }
    }
    await Promise.all([worker(), worker()]);
    links.push(...ordered.filter(Boolean).slice(0, 5));
  } catch {
    unavailable = true;
  }
  return { links, unavailable };
}
