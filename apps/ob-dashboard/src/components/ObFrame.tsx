import { useMatches, useNavigate, useRouterState } from "@tanstack/react-router";
import { AppShell, AppShellBrand, Icon, Pill, Select } from "@slashsuite/ui-react";
import { type ChangeEvent, type ReactNode, useEffect } from "react";
import { LiveBadge } from "../../../../platform/dashboard-kit/src/components/LiveBadge.tsx";
import type { ProjectGroup } from "../../../../platform/dashboard-kit/src/server/groups.ts";
import { useTestWorkspace } from "../lib/use-test-workspace.ts";
import { AlertBell } from "./AlertBell.tsx";
import { ProjectAccount, projectLinks, WorkspaceSwitch } from "./jasper/JasperSidebar.tsx";

const WORK = ["Home", "Queue", "Timeline", "Alerts", "Overview"];
const OPERATIONS = ["Tokens", "Models", "Machine", "Schedules"];

const ALL_TEAMS = "";

function withTeam(href: string, team: string): string {
  if (!team) return href;
  return `${href}?${new URLSearchParams({ team }).toString()}`;
}

export function ObFrame({ children, groups = [] }: { children: ReactNode; groups?: ProjectGroup[] }) {
  const { pathname, team: queryTeam } = useRouterState({
    select: (s) => {
      const search = s.location.search as Record<string, unknown>;
      return {
        pathname: s.location.pathname,
        team: typeof search.team === "string" && search.team ? search.team : ALL_TEAMS,
      };
    },
  });
  const projects = pathname === "/projects" || pathname.startsWith("/projects/");
  const team = projects ? ALL_TEAMS : queryTeam;
  const test = useTestWorkspace();
  const navigate = useNavigate();
  const group = groups.find((g) => g.id === team);
  const selectedTeam = group?.id ?? ALL_TEAMS;
  // A team that matches no group (a typo, or a team with no projects left) means All teams: drop it from the URL so
  // every page and the header agree.
  const unknownTeam = groups.length > 0 && team !== ALL_TEAMS && selectedTeam === ALL_TEAMS;
  useEffect(() => {
    if (!unknownTeam) return;
    void navigate({
      to: pathname as never,
      search: ((prev: Record<string, unknown>) => ({ ...prev, team: undefined })) as never,
      replace: true,
    });
  }, [unknownTeam, pathname, navigate]);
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
  const person = useMatches({
    select: matches => matches.find(match => match.routeId === "/projects")?.context.person,
  });
  const workspace = projects && person ? { path: pathname, test, person } : undefined;
  function page(label: string) {
    const path = label === "Home" ? "/" : "/" + label.toLowerCase();
    return { label, href: withTeam(path, selectedTeam), selected: pathname === path };
  }
  const work = WORK.map(page);
  const operations = OPERATIONS.map(page);
  return (
    <AppShell
      bleed="full"
      brand={
        <>
          {/* On a phone the marker takes the place of the name, so the bell, connection badge and Menu still fit. */}
          <AppShellBrand collapse={test} logo={<img src="/omnislash-logo-light.svg" alt="" />} label="OmniSlash" href={withTeam("/", selectedTeam)} />
          {test && <aside><strong><Pill tone="warn">TEST</Pill></strong></aside>}
        </>
      }
      sidenav={[
        { label: "Work", mark: <Icon name="briefcase" />, current: work.some(item => item.selected), items: work },
        { label: "Operations", mark: <Icon name="settings" />, current: operations.some(item => item.selected), items: operations },
        { label: "Projects", mark: <Icon name="grid" />, current: projects,
          items: workspace ? projectLinks(workspace) : [{ label: "Projects", href: "/projects", selected: projects }] },
      ]}
      sidenavLabel="Pages"
      sidenavOpen="all"
      sidenavDivider
      sidenavFooter={workspace && <ProjectAccount person={workspace.person} />}
      sidenavHeader={workspace ? <WorkspaceSwitch {...workspace} /> : !projects && (
        <Select
          aria-label="Team"
          width="full"
          size="sm"
          value={selectedTeam}
          onChange={onTeamChange}
          items={[{ value: ALL_TEAMS, label: "All teams" }, ...groups.map((g) => ({ value: g.id, label: g.label }))]}
        />
      )}
      controls={
        <>
          <AlertBell team={selectedTeam || undefined} />
          <LiveBadge />
        </>
      }
    >
      {!projects && (
        <p className="pb-4 text-[14px] wrap-anywhere lg:hidden">{group?.label ?? "All teams"}</p>
      )}
      {/* AppShell owns the gutters. Keep the old 72rem column minus its two 1.5rem insets. */}
      {projects || pathname === "/machine" ? children : <div className="max-w-[69rem]">{children}</div>}
    </AppShell>
  );
}
