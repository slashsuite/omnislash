import { createFileRoute } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef } from "react";
import { MachinePage } from "../components/MachinePage.tsx";
import { RoleMachine } from "../components/RoleMachine.tsx";
import { boxOfClick } from "../components/StateTickets.tsx";
import { teamSearch, type TeamSearch } from "../components/GroupPicker.tsx";
import { getMachine } from "../server/machine.ts";

// OS-165: the role state machine (platform/state-machine, through roleDefinition) with every in-flight spinoff on its
// state, and (OS-241) every open ticket no row is working on its planning state. OS-308: drawn by uislash's
// StateMachine, every state a box and every move an arrow (the persona swimlanes of OS-261 are on /overview).
// Clicking a state's box opens the list of its tickets under the graph; each one opens in the item drawer.

export const Route = createFileRoute("/machine")({
  validateSearch: (s: Record<string, unknown>): TeamSearch => teamSearch(s),
  loaderDeps: ({ search }) => ({ team: search.team }),
  loader: async ({ deps }) => await getMachine({ data: { team: deps.team } }),
  component: Machine,
});

function Machine() {
  const view = Route.useLoaderData();
  return (
    <MachinePage
      view={view}
      bleed
      title="Machine"
      description="Every spinoff in flight, and every open ticket still being planned, on the state of the role machine it is in. It moves as builders and the architect hand work on. Click a state to list its tickets."
      drawing={({ openState }) => (
        // StateMachine shrinks the graph to fit its frame, which takes its labels under 14px on a phone and on most
        // desktops. At `min-w-max` the frame is as wide as the graph, so it draws at full size and this box scrolls it.
        <GraphScroll>
          {/* A click in a box opens its list below; the keyboard reaches the same lists there. */}
          {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
          <div
            onClick={(e) => {
              const state = boxOfClick(e.target);
              if (state) openState(state);
            }}
            className="min-w-max [&_[data-measure^='n:']]:cursor-pointer [&_div:has(>[data-measure^='l:'])]:cursor-pointer"
          >
            <RoleMachine tickets={view.rows} />
          </div>
        </GraphScroll>
      )}
    />
  );
}

/**
 * Scrolls a graph wider than the screen sideways. The machine starts in the middle of its width, so the first time the
 * graph overflows the box it is scrolled to the middle, not left on the empty edge.
 */
function GraphScroll({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    const graph = el?.firstElementChild;
    if (!el || !graph || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (el.scrollWidth <= el.clientWidth) return;
      el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
      observer.disconnect();
    });
    observer.observe(graph);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={box} data-testid="machine-scroll" className="overflow-x-auto">
      {children}
    </div>
  );
}
