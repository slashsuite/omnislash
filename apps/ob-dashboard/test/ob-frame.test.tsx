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

async function header(path: string, groups: ProjectGroup[] | null = []): Promise<string> {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <ObFrame groups={groups} session={null}>page</ObFrame> }),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return renderToString(<RouterProvider router={router} />);
}

/** The Pages nav's links, in order, with whether each is marked current. */
function navLinks(html: string): { href: string; label: string; current: boolean }[] {
  const rail = /<aside[^>]*aria-label="Pages"[^>]*>(.*?)<\/aside>/s.exec(html)?.[1] ?? "";
  const nav = [...rail.matchAll(/<nav[^>]*>(.*?)<\/nav>/gs)].map(match => match[1]).join("");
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
  for (const page of ["/", "/focus", "/queue", "/alerts", "/tokens", "/models", "/timeline", "/machine", "/overview", "/schedules"]) {
    test(`on ${page} the nav marks ${page} as the current page`, async () => {
      const links = navLinks(await header(page));
      expect(links.map((l) => [l.href, l.label])).toEqual([
        ["/", "Home"],
        ["/focus", "Today’s Focus"],
        ["/queue", "Queue"],
        ["/timeline", "Timeline"],
        ["/alerts", "Alerts"],
        ["/overview", "Overview"],
        ["/projects", "All projects"],
        ["/projects/my-work", "My work"],
        ["/projects/steering", "Steering"],
        ["/projects/requests/new", "New request"],
        ["/tokens", "Tokens"],
        ["/models", "Models"],
        ["/machine", "Machine"],
        ["/schedules", "Schedules"],
      ]);
      expect(links.filter((l) => l.current).map((l) => l.href)).toEqual([page]);
    });
  }

  for (const path of ["/projects", "/projects/my-work"]) {
    test(`${path} marks Projects current and ignores the team filter`, async () => {
      const html = await header(`${path}?team=slash`, GROUPS);
      expect(navLinks(html).filter(link => link.current).map(link => link.href)).toEqual([path]);
      expect(teamSelect(html).options.find(o => o.selected)?.value).toBe("");
      expect(html).not.toContain("team=slash");
      expect(html).toContain('aria-label="No alerts"');
    });
  }

  test("renders Team selector with All teams, each team, and Other, and preserves ?team= across the shared team links", async () => {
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
      "/focus",
      "/queue?team=slash",
      "/timeline?team=slash",
      "/alerts?team=slash",
      "/overview?team=slash",
      "/projects", "/projects/my-work", "/projects/steering", "/projects/requests/new",
      "/tokens?team=slash",
      "/models?team=slash",
      "/machine?team=slash",
      "/schedules?team=slash",
    ]);
    expect(links.filter((l) => l.current).map((l) => l.label)).toEqual(["Queue"]);
    // Brand link and AlertBell link preserve ?team= as well.
    expect(html).toContain('href="/?team=slash"');
    expect(html).toMatch(/<a[^>]*href="\/alerts\?team=slash"[^>]*aria-label="No alerts"|<a[^>]*aria-label="No alerts"[^>]*href="\/alerts\?team=slash"/);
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

test("an unavailable team list keeps the filter, label and alert link consistent", async () => {
  const html = await header("/?team=slash", null);
  expect(teamSelect(html).options.find(option => option.selected)).toEqual({ value: "slash", label: "slash", selected: true });
  expect(html).toContain('href="/alerts?team=slash"');
});
