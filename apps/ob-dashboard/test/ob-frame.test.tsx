// OS-24: the OB header nav lists the pages that exist (Home, Projects, Queue, Alerts, Tokens, Models, Timeline, Machine, Overview, Schedules), in that order, and marks
// the current one with aria-current. The e2e (e2e/home.spec.ts) checks the same at desktop and phone width.
import { describe, expect, mock, test } from "bun:test";
import { renderToString } from "react-dom/server";

void mock.module("../../../platform/dashboard-kit/src/lib/useRealtime.ts", () => ({
  useRealtime: () => ({ snap: null, connected: false }),
}));

const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import("@tanstack/react-router");
const { ObFrame } = await import("../src/components/ObFrame.tsx");

import type { ProjectGroup } from "../../../platform/dashboard-kit/src/server/groups.ts";

const GROUPS: ProjectGroup[] = [
  { id: "personal", label: "🏠 Personal", projects: [{ id: "budget", label: "Budget" }] },
  { id: "slash", label: "⚔️ Slash", projects: [{ id: "omnislash", label: "OmniSlash" }] },
  { id: "_other", label: "Other", projects: [{ id: "misc", label: "Misc" }] },
];

async function header(path: string, groups: ProjectGroup[] = []): Promise<string> {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <ObFrame groups={groups}>page</ObFrame> }),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return renderToString(<RouterProvider router={router} />);
}

/** The Pages nav's links, in order, with whether each is marked current. */
function navLinks(html: string): { href: string; label: string; current: boolean }[] {
  const nav = /<nav[^>]*aria-label="Pages"[^>]*>(.*?)<\/nav>/s.exec(html)?.[1] ?? "";
  return [...nav.matchAll(/<a([^>]*)>(.*?)<\/a>/gs)].map(([, attrs, inner]) => ({
    href: /href="([^"]*)"/.exec(attrs!)?.[1] ?? "",
    label: inner!.replace(/<[^>]+>/g, ""),
    current: /aria-current="page"/.test(attrs!),
  }));
}

/** The Team select's options and selected value from the SSR markup. */
function teamSelect(html: string): { options: { value: string; label: string; selected: boolean }[] } {
  const select = /<select[^>]*aria-label="Team"[^>]*>(.*?)<\/select>/s.exec(html)?.[1] ?? "";
  return {
    options: [...select.matchAll(/<option([^>]*)>(.*?)<\/option>/gs)].map(([, attrs, label]) => ({
      value: /value="([^"]*)"/.exec(attrs!)?.[1] ?? "",
      label: label!.replace(/<[^>]+>/g, ""),
      selected: /\bselected\b/.test(attrs!),
    })),
  };
}

describe("ObFrame nav (OS-24)", () => {
  for (const page of ["/", "/queue", "/alerts", "/tokens", "/models", "/timeline", "/machine", "/overview", "/schedules"]) {
    test(`on ${page} the nav marks ${page} as the current page`, async () => {
      const links = navLinks(await header(page));
      expect(links.map((l) => [l.href, l.label])).toEqual([
        ["/", "Home"],
        ["/projects", "Projects"],
        ["/queue", "Queue"],
        ["/alerts", "Alerts"],
        ["/tokens", "Tokens"],
        ["/models", "Models"],
        ["/timeline", "Timeline"],
        ["/machine", "Machine"],
        ["/overview", "Overview"],
        ["/schedules", "Schedules"],
      ]);
      expect(links.filter((l) => l.current).map((l) => l.href)).toEqual([page]);
    });
  }

  test("renders Team selector with All teams, each team, and Other, and preserves ?team= across all links", async () => {
    const html = await header("/queue?team=slash", GROUPS);
    expect(teamSelect(html).options).toEqual([
      { value: "", label: "All teams", selected: false },
      { value: "personal", label: "🏠 Personal", selected: false },
      { value: "slash", label: "⚔️ Slash", selected: true },
      { value: "_other", label: "Other", selected: false },
    ]);
    const links = navLinks(html);
    expect(links.map((l) => l.href)).toEqual([
      "/?team=slash",
      "/projects",
      "/queue?team=slash",
      "/alerts?team=slash",
      "/tokens?team=slash",
      "/models?team=slash",
      "/timeline?team=slash",
      "/machine?team=slash",
      "/overview?team=slash",
      "/schedules?team=slash",
    ]);
    expect(links.filter((l) => l.current).map((l) => l.label)).toEqual(["Queue"]);
    // Brand link and AlertBell link preserve ?team= as well.
    expect(html).toContain('href="/?team=slash"');
    expect(html).toMatch(/<a[^>]*href="\/alerts\?team=slash"[^>]*aria-label="No alerts"|<a[^>]*aria-label="No alerts"[^>]*href="\/alerts\?team=slash"/);
  });

  test("Projects links to bare /projects with and without a team, and is never the current page", async () => {
    for (const path of ["/", "/?team=slash", "/queue?team=slash", "/alerts"]) {
      const links = navLinks(await header(path, GROUPS));
      expect(links.map((l) => l.label).slice(0, 2)).toEqual(["Home", "Projects"]);
      const projects = links.find((l) => l.label === "Projects");
      expect(projects).toEqual({ href: "/projects", label: "Projects", current: false });
      expect(links.filter((l) => l.current)).toHaveLength(1);
    }
  });

  test("defaults the Team selector to All teams when ?team= is omitted or unknown", async () => {
    const bare = teamSelect(await header("/", GROUPS));
    expect(bare.options.find((o) => o.selected)?.value).toBe("");
    const unknownHtml = await header("/?team=nonexistent", GROUPS);
    expect(teamSelect(unknownHtml).options.find((o) => o.selected)?.value).toBe("");
    // The links drop a team that matches no group, so the header and the pages agree.
    expect(navLinks(unknownHtml).every((l) => !l.href.includes("team="))).toBe(true);
    expect(unknownHtml).not.toContain("team=nonexistent");
  });
});
