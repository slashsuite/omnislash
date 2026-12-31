import { useMatches, useNavigate, useRouterState } from "@tanstack/react-router";
import { AppShell, AppShellBrand, Caption, Cluster, LinkProvider, type LinkAdapterProps, Pill, Select, Text } from "@slashsuite/ui-react";
import { createContext, useContext, type ChangeEvent, type ReactNode, useEffect, useSyncExternalStore } from "react";
import { LiveBadge } from "../../../../platform/dashboard-kit/src/components/LiveBadge.tsx";
import type { ProjectGroup } from "../../../../platform/dashboard-kit/src/server/groups.ts";
import { testDestination, unavailable, unavailablePage, useTestWorkspace } from "../lib/use-test-workspace.ts";
import { AlertBell } from "./AlertBell.tsx";
import { MobileAccount, ProjectAccount, projectLinks, WorkspaceSwitch } from "./jasper/JasperSidebar.tsx";

const FOCUS_PATH = "/focus";
const WORK = ["Home", "Queue", "Timeline", "Alerts", "Overview"];
const SETTINGS = ["Tokens", "Models", "Machine", "Schedules"];

const ALL_TEAMS = "";

function withTeam(href: string, team: string): string {
  if (!team) return href;
  return `${href}?${new URLSearchParams({ team }).toString()}`;
}

export const DashboardTeam = createContext(ALL_TEAMS);
export const ProjectsHref = createContext<string | undefined>("/projects");

function DashboardLink({ href, ...props }: LinkAdapterProps) {
  const projectsHref = useContext(ProjectsHref);
  if (!projectsHref && /^\/projects(?:\/|$)/.test(href)) {
    return <a {...props} aria-disabled="true" role="link" />;
  }
  return <a {...props} href={href} />;
}

const memory = new Map<string, string>();

function subscribe(refresh: () => void) {
  window.addEventListener("dashboard-preference", refresh);
  return () => window.removeEventListener("dashboard-preference", refresh);
}

function remember(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value);
    memory.delete(key);
  } catch {
    memory.set(key, value);
  }
  window.dispatchEvent(new Event("dashboard-preference"));
}

function usePreference(key: string) {
  return useSyncExternalStore(subscribe, () => {
    if (memory.has(key)) return memory.get(key);
    try {
      return sessionStorage.getItem(key) ?? "";
    } catch {
      return "";
    }
  }, () => undefined);
}

type Session = Parameters<typeof ProjectAccount>[0]["person"] & { personId: number };

export function ObFrame({ children, groups, session, retry }: {
  children: ReactNode;
  groups?: ProjectGroup[] | null;
  retry?: (() => void) | undefined;
  session?: Session | null | undefined;
}) {
  const { pathname, searchStr } = useRouterState({ select: s => s.location });
  const route = useMatches({ select: matches => matches.length > 1 ? matches.at(-1)?.routeId : undefined }) ?? pathname;
  const projects = /^\/projects(?:\/|$)/.test(route);
  const filtered = pathname === "/" || [...WORK, ...SETTINGS].some(label => route === "/" + label.toLowerCase());
  const focusPage = route === FOCUS_PATH;
  const showTeam = filtered || focusPage;
  const queryTeam = showTeam ? new URLSearchParams(searchStr).get("team") ?? undefined : undefined;
  const saved = usePreference("dashboard.team");
  const team = queryTeam ?? (focusPage ? ALL_TEAMS : saved ?? ALL_TEAMS);
  const test = useTestWorkspace();
  if (test) groups = null;
  const group = groups?.find(g => g.id === team);
  const selectedTeam = groups && !group ? ALL_TEAMS : team;
  const navigationTeam = focusPage ? saved ?? ALL_TEAMS : selectedTeam;
  const teamLabel = group?.label ?? (selectedTeam || "All teams");
  const teams = groups?.map(g => ({ value: g.id, label: g.label }))
    ?? (selectedTeam ? [{ value: selectedTeam, label: selectedTeam }] : []);
  const navigate = useNavigate();

  useEffect(() => {
    // Wait for the tab snapshot before removing an explicit clear from the URL.
    if (focusPage || saved === undefined) return;
    if ((groups || queryTeam === "") && selectedTeam !== saved) remember("dashboard.team", selectedTeam);
    if (!filtered || queryTeam === (selectedTeam || undefined)) return;
    void navigate({
      to: pathname as never,
      search: ((prev: Record<string, unknown>) => ({ ...prev, team: selectedTeam || undefined })) as never,
      replace: true,
    });
  }, [groups, queryTeam, selectedTeam, saved, filtered, focusPage, pathname, navigate]);
  const onTeamChange = (e: ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value;
    if (!filtered && !focusPage) return remember("dashboard.team", next);
    void navigate({
      to: pathname as never,
      search: ((prev: Record<string, unknown>) => ({ ...prev, team: next, project: undefined })) as never,
    });
  };
  const routePerson = useMatches({
    select: matches => matches[0]?.context.testPerson ??
      matches.find(match => match.routeId === "/projects")?.context.person,
  });
  const person = projects ? routePerson : session;
  const workspaceKey = `dashboard.workspace.${person?.personId}`;
  const remembered = usePreference(workspaceKey);
  const staff = !!person?.staff;
  useEffect(() => {
    if (projects && staff) remember(workspaceKey, test ? "Test" : "Live");
  }, [projects, staff, workspaceKey, test]);
  const projectTest = staff && (projects ? test : remembered === "Test");
  const workspace = person ? { path: route, test: projectTest, person } : undefined;
  const current = route.replace(/\/$/, "") || "/";
  const blocked = current === unavailable ? unavailablePage(new URLSearchParams(searchStr).get("page")) : undefined;
  function page(label: string) {
    const path = label === "Home" ? "/" : label === "Today’s Focus" ? FOCUS_PATH : "/" + label.toLowerCase();
    const href = test ? testDestination(path) : withTeam(path, path === FOCUS_PATH ? "" : navigationTeam);
    return { label, href, selected: test ? blocked?.label === label : current === path };
  }
  const settings = SETTINGS.map(page);
  const activeSetting = settings.find(item => item.selected);
  const settingsLabel = activeSetting ? `Settings · ${activeSetting.label}` : "Settings";
  const pendingWorkspace = !projects && ((session === undefined && !retry) || (staff && remembered === undefined));
  const projectsHref = pendingWorkspace ? undefined : projectTest ? "/projects/test" : "/projects";
  return (
    <ProjectsHref.Provider value={projectsHref}>
      <LinkProvider link={DashboardLink}>
        <AppShell
          bleed="full"
          sidenavMode="fixed"
          sidenavLabel="Pages"
          brand={<AppShellBrand collapse={staff} logo={<img src="/omnislash-logo-light.svg" alt="" />} label="OmniSlash" href={page("Home").href} />}
          controls={<>
            {person && <WorkspaceSwitch person={person} test={test} path={route} search={searchStr} />}
            {!test && <><AlertBell team={navigationTeam || undefined} /><LiveBadge /></>}
          </>}
          sidenavHeader={!test &&
            <Select aria-label="Team" width="full" size={{ base: "md", md: "sm" }} value={selectedTeam} onChange={onTeamChange}
              items={[{ value: ALL_TEAMS, label: "All teams" }, ...teams]} />
          }
          sidenav={[
            { label: "Work", items: [page("Home"), page("Today’s Focus"), ...WORK.slice(1).map(page)] },
            { label: "Projects",
              items: projectLinks(workspace ?? { path: route, test: false }) },
          ]}
          sidenavFooter={<>
            <Cluster gap="xs">
              {person ? <Text strong>{settingsLabel}</Text> : (
                <Caption>{retry && activeSetting ? activeSetting.label : settingsLabel}</Caption>
              )}
              {retry && <Pill tone="warn" icon="alert">Account error</Pill>}
            </Cluster>
            <ProjectAccount person={person} retry={retry} settings={{ label: "Settings", items: settings }} />
          </>}
        >
          <div className="pb-4 text-sm wrap-anywhere lg:hidden">
            <Cluster gap="xs" justify={showTeam ? "between" : "end"}>
              {showTeam && <Caption>{teamLabel}</Caption>}
              <MobileAccount person={person} retry={retry} />
            </Cluster>
          </div>
          <DashboardTeam.Provider value={selectedTeam}>
            {projects || pathname === "/machine" ? children : <div className="max-w-[70rem]">{children}</div>}
          </DashboardTeam.Provider>
        </AppShell>
      </LinkProvider>
    </ProjectsHref.Provider>
  );
}
