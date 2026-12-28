// OB-2207: the OB dashboard's header bell reads the live alert count from the realtime snapshot.
import { describe, expect, mock, test } from "bun:test";
import { renderToString } from "react-dom/server";

const rt: { snap: { alertCount: number; alertCountsByTeam?: Record<string, number> } | null } = { snap: null };
void mock.module("../../../platform/dashboard-kit/src/lib/useRealtime.ts", () => ({
  useRealtime: () => ({ snap: rt.snap, connected: rt.snap !== null }),
}));

const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import("@tanstack/react-router");
const { AlertBell } = await import("../src/components/AlertBell.tsx");

async function renderBell(team?: string): Promise<string> {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <AlertBell team={team} /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return renderToString(<RouterProvider router={router} />);
}

describe("AlertBell (OB-2207)", () => {
  test("shows the snapshot's live count and links to /alerts (serve.test.ts covers the empty label)", async () => {
    rt.snap = { alertCount: 3, alertCountsByTeam: { slash: 2, _other: 1 } };
    const html = await renderBell();
    expect(html).toContain('aria-label="3 alerts need attention');
    expect(html).toContain('href="/alerts"');
    expect(html).toMatch(/>3<\/span>/);
  });

  test("scopes count and link to the active team when team is set", async () => {
    rt.snap = { alertCount: 5, alertCountsByTeam: { slash: 2, _other: 1 } };
    const slash = await renderBell("slash");
    expect(slash).toContain('aria-label="2 alerts need attention');
    expect(slash).toContain('href="/alerts?team=slash"');
    expect(slash).toMatch(/>2<\/span>/);

    const other = await renderBell("_other");
    expect(other).toContain('aria-label="1 alert need attention');
    expect(other).toContain('href="/alerts?team=_other"');
    expect(other).toMatch(/>1<\/span>/);

    const quiet = await renderBell("personal");
    expect(quiet).toContain('aria-label="No alerts"');
    expect(quiet).toContain('href="/alerts?team=personal"');
  });
});
