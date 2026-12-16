import { useNavigate, useRouterState } from "@tanstack/react-router";
import { AppShell, AppShellBrand, Select, Tabs } from "@slashsuite/ui-react";
import type { ChangeEvent, ReactNode } from "react";
import { LiveBadge } from "../../../../platform/dashboard-kit/src/components/LiveBadge.tsx";
import type { ProjectGroup } from "../../../../platform/dashboard-kit/src/server/groups.ts";
import { AlertBell } from "./AlertBell.tsx";

// OB-2207: the OB dashboard's header: the app name (the way home), the page nav, then the team filter, the alert
// bell and the live badge. OS-24 (OB-2199 step 8): the nav lists only the pages that exist; OS-25 added Queue and
// OS-27 Timeline, and OS-308 Overview. Below `md` AppShell moves the nav into its Menu, so every page stays reachable
// on a phone.
const PAGES = [
  { label: "Home", href: "/" },
  { label: "Queue", href: "/queue" },
  { label: "Alerts", href: "/alerts" },
  { label: "Tokens", href: "/tokens" },
  { label: "Models", href: "/models" },
  { label: "Timeline", href: "/timeline" },
  { label: "Machine", href: "/machine" },
  { label: "Overview", href: "/overview" },
  { label: "Schedules", href: "/schedules" },
] as const;

const ALL_TEAMS = "";

function withTeam(href: string, team: string): string {
  if (!team) return href;
  return `${href}?${new URLSearchParams({ team }).toString()}`;
}

export function ObFrame({ children, groups = [] }: { children: ReactNode; groups?: ProjectGroup[] }) {
  const { pathname, team } = useRouterState({
    select: (s) => {
      const search = s.location.search as Record<string, unknown>;
      return {
        pathname: s.location.pathname,
        team: typeof search.team === "string" && search.team ? search.team : ALL_TEAMS,
      };
    },
  });
  const navigate = useNavigate();
  const selectedTeam = groups.some((g) => g.id === team) ? team : ALL_TEAMS;
  const onTeamChange = (e: ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value;
    void navigate({
      to: pathname as never,
      search: ((prev: Record<string, unknown>) => ({
        ...prev,
        team: next || undefined,
        project: undefined,
      })) as never,
    });
  };
  return (
    // 0.11 sets running text at 1rem; the OB dashboard keeps the 14px step, as the dashboard does.
    // The machine's graph is wider than the page's column, so /machine takes the whole width (MachinePage pads the rest).
    <AppShell
      density="compact"
      bleed={pathname === "/machine" ? "full" : false}
      brand={<AppShellBrand logo={<img src="/omnislash-logo-light.svg" alt="" />} label="OmniSlash" href={withTeam("/", team)} />}
      nav={<Tabs label="Pages" items={PAGES.map((p) => ({ label: p.label, href: withTeam(p.href, team), selected: pathname === p.href }))} />}
      controls={
        <>
          <Select
            aria-label="Team"
            size="sm"
            value={selectedTeam}
            onChange={onTeamChange}
            items={[{ value: ALL_TEAMS, label: "All teams" }, ...groups.map((g) => ({ value: g.id, label: g.label }))]}
          />
          <AlertBell team={team || undefined} />
          <LiveBadge />
        </>
      }
    >
      {children}
    </AppShell>
  );
}
