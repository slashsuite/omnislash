import type { Store } from "../../../../cli/src/db/store.ts";
import { RELEASE_STAGES, releaseRegister, showingLine } from "../../../../cli/src/releases.ts";

export const CARDS_PER_STAGE = 5;

// One register read supplies every number on the page. Only the allowed fields leave the server.
export async function projectsHome(store: Store, perStage = CARDS_PER_STAGE, workspace: "live" | "test" = "live", now = Date.now()) {
  const { rows, counts } = await releaseRegister(store, { workspace });
  const active = rows.filter((row) => row.state === "active");
  const stages = Object.keys(RELEASE_STAGES).map(Number).map((stage) => {
    const count = counts.byStage[stage] ?? 0;
    const cards = active.filter((row) => row.stage === stage).slice(0, perStage)
      .map((row) => ({ id: row.id, business: row.business, title: row.title }));
    return { stage, name: RELEASE_STAGES[stage]!, count, cards, showing: showingLine(cards.length, count) };
  });
  const { active: activeCount, paused, closed } = counts.byState;
  const list = active.map(({ id, title, business, stage, stage_entered_at }) => {
    const elapsed = now - Date.parse(stage_entered_at);
    const days = Number.isFinite(elapsed) ? Math.max(0, Math.floor(elapsed / 86400000)) : null;
    return { id, title, business, stage, days };
  });
  return { counts: { initiatives: counts.initiatives, active: activeCount, paused, closed }, stages, list };
}

export type ProjectsHome = Awaited<ReturnType<typeof projectsHome>>;
