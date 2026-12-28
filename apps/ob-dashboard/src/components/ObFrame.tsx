import { useMatches, useNavigate, useRouterState } from "@tanstack/react-router";
import { AppShell, AppShellBrand, Pill, Select } from "@slashsuite/ui-react";
import { createContext, type ChangeEvent, type ReactNode, useEffect, useSyncExternalStore } from "react";
import { LiveBadge } from "../../../../platform/dashboard-kit/src/components/LiveBadge.tsx";
import type { ProjectGroup } from "../../../../platform/dashboard-kit/src/server/groups.ts";
import { useTestWorkspace } from "../lib/use-test-workspace.ts";
import { AlertBell } from "./AlertBell.tsx";
import { ProjectAccount, projectLinks, WorkspaceSwitch } from "./jasper/JasperSidebar.tsx";

const WORK = ["Home", "Queue", "Timeline", "Alerts", "Overview"];
const SETTINGS = ["Tokens", "Models", "Machine", "Schedules"];

const ALL_TEAMS = "";

function withTeam(href: string, team: string): string {
  if (!team) return href;
  return `${href}?${new URLSearchParams({ team }).toString()}`;
}

export const ProjectsHref = createContext("/projects");

// Full page loads and client-side navigation share the same per-tab preferences.
// A direct URL always takes precedence in the section it controls.
function subscribe(refresh: () => void) {
  window.addEventListener("dashboard-preference", refresh);
  return () => window.removeEventListener("dashboard-preference", refresh);
}

function remember(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value);
    window.dispatchEvent(new Event("dashboard-preference"));
  } catch {
    // The URL still works without storage.
  }
}

function usePreference(key: string) {
  return useSyncExternalStore(subscribe, () => {
    try {
      return sessionStorage.getItem(key) ?? "";
    } catch {
      return "";
    }
  }, () => undefined);
}

type Session = Parameters<typeof ProjectAccount>[0]["person"] & { personId: number };

export function ObFrame({ children, groups, session }: {
  children: ReactNode;
  groups?: ProjectGroup[] | null;
  session?: Session | null;
}) {
  const { pathname, searchStr } = useRouterState({ select: s => s.location });
  const projects = /^\/projects(?:\/|$)/.test(pathname);
  const filtered = pathname === "/" || [...WORK, ...SETTINGS].some(label => pathname === "/" + label.toLowerCase());
  const queryTeam = filtered ? new URLSearchParams(searchStr).get("team") ?? undefined : undefined;
  const saved = usePreference("dashboard.team");
  const team = queryTeam ?? saved ?? ALL_TEAMS;
  const group = groups?.find(g => g.id === team);
  const selectedTeam = groups && !group ? ALL_TEAMS : team;
  const test = useTestWorkspace();
  const navigate = useNavigate();

  useEffect(() => {
    // Wait for the tab snapshot before removing an explicit clear from the URL.
    if (saved === undefined || (!groups && queryTeam !== "")) return;
    if (selectedTeam !== saved) remember("dashboard.team", selectedTeam);
    if (!filtered || queryTeam === (selectedTeam || undefined)) return;
    void navigate({
      to: pathname as never,
      search: ((prev: Record<string, unknown>) => ({ ...prev, team: selectedTeam || undefined })) as never,
      replace: true,
    });
  }, [groups, queryTeam, selectedTeam, saved, filtered, pathname, navigate]);
  const onTeamChange = (e: ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value;
    if (!filtered) return remember("dashboard.team", next);
    void navigate({
      to: pathname as never,
      search: ((prev: Record<string, unknown>) => ({ ...prev, team: next, project: undefined })) as never,
    });
  };
  const routePerson = useMatches({
    select: matches => matches.find(match => match.routeId === "/projects")?.context.person,
  });
  const person = projects ? routePerson : session;
  const workspaceKey = `dashboard.workspace.${person?.personId}`;
  const remembered = usePreference(workspaceKey);
  const staff = !!person?.staff;
  useEffect(() => {
    if (projects && staff) remember(workspaceKey, test ? "Test" : "Live");
  }, [projects, staff, workspaceKey, test]);
  const projectTest = staff && (projects ? test : remembered === "Test");
  const workspace = person ? { path: pathname, test: projects ? test : projectTest, person } : undefined;
  function page(label: string) {
    const path = label === "Home" ? "/" : "/" + label.toLowerCase();
    return { label, href: withTeam(path, selectedTeam), selected: pathname === path };
  }
  return (
    <AppShell
      bleed="full"
      sidenavMode="fixed"
      sidenavLabel="Pages"
      brand={<AppShellBrand collapse={projectTest} logo={<img src="/omnislash-logo-light.svg" alt="" />} label="OmniSlash" href={withTeam("/", selectedTeam)} />}
      controls={<>
        {projectTest && <Pill tone="accent">TEST</Pill>}
        <AlertBell team={selectedTeam || undefined} />
        <LiveBadge />
      </>}
      sidenavHeader={
        <Select aria-label="Team" width="full" size="md" value={selectedTeam} onChange={onTeamChange}
          items={[{ value: ALL_TEAMS, label: "All teams" }, ...(groups ?? []).map(g => ({ value: g.id, label: g.label }))]} />
      }
      sidenav={[
        { label: "Work", items: WORK.map(page) },
        { label: "Projects", control: workspace && <WorkspaceSwitch {...workspace} />,
          items: projectLinks(workspace ?? { path: pathname, test: false }) },
        { label: "Settings", placement: "end", items: SETTINGS.map(page) },
      ]}
      sidenavFooter={person && <ProjectAccount person={person} />}
    >
      {filtered && <p className="pb-4 text-sm wrap-anywhere lg:hidden">{group?.label ?? "All teams"}</p>}
      <ProjectsHref.Provider value={projectTest ? "/projects/test" : "/projects"}>
        {projects || pathname === "/machine" ? children : <div className="max-w-[70rem]">{children}</div>}
      </ProjectsHref.Provider>
    </AppShell>
  );
}
