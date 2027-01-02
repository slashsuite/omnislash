import { createFileRoute } from "@tanstack/react-router";
import { MachinePage } from "../components/MachinePage.tsx";
import { RoleSwimlanes } from "../components/RoleSwimlanes.tsx";
import { teamSearch, type TeamSearch } from "../components/GroupPicker.tsx";
import { getMachine } from "../server/machine.ts";





export const Route = createFileRoute("/overview")({
  validateSearch: (s: Record<string, unknown>): TeamSearch => teamSearch(s),
  loaderDeps: ({ search }) => ({ team: search.team }),
  loader: async ({ deps }) => await getMachine({ data: { team: deps.team } }),
  component: Overview,
});

function Overview() {
  const view = Route.useLoaderData();
  return (
    <MachinePage
      view={view}
      title="Overview"
      description="Who does what, where: one lane per persona, one column per stage, from an idea to a shipped ticket. Every spinoff in flight and every open ticket still being planned sits on the state it is in, and moves as the work is handed on. Click a state to list its tickets."
      drawing={({ openState, openTicket }) => <RoleSwimlanes tickets={view.rows} onOpenState={openState} onOpenTicket={openTicket} />}
    />
  );
}
