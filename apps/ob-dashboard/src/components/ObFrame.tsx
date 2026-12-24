import { useNavigate, useRouterState } from "@tanstack/react-router";
import { AppShell, AppShellBrand, Container, Pill, Select, Tabs } from "@slashsuite/ui-react";
import { type ChangeEvent, type ReactNode, useEffect } from "react";
import { LiveBadge } from "../../../../platform/dashboard-kit/src/components/LiveBadge.tsx";
import type { ProjectGroup } from "../../../../platform/dashboard-kit/src/server/groups.ts";
import { useTestWorkspace } from "../lib/use-test-workspace.ts";
import { AlertBell } from "./AlertBell.tsx";

// OB-2207: the OB dashboard's header: the app name (the way home), the page nav, then the team filter, the alert
// bell and the live badge. OS-24 (OB-2199 step 8): the nav lists only the pages that exist; OS-25 added Queue and
// OS-27 Timeline, and OS-308 Overview. Below `md` AppShell moves the nav into its Menu, so every page stays reachable
// on a phone. Projects links to the workspace on screen and to Live from every other page. It has its own sign-in
// and workspaces, so the team filter does not travel there, and only sign-in omits the frame.
const PAGES = [
  { label: "Home", href: "/" },
  { label: "Projects", href: "/projects" },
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
  return (
    // Projects and Machine supply their own page width and padding.
    <AppShell
      density={projects ? undefined : "compact"}
      bleed="full"
      brand={
        <>
          {/* On a phone the marker takes the place of the name, so the bell, connection badge and Menu still fit. */}
          <AppShellBrand collapse={test} logo={<img src="/omnislash-logo-light.svg" alt="" />} label="OmniSlash" href={withTeam("/", selectedTeam)} />
          {test && <aside><strong><Pill tone="warn">TEST</Pill></strong></aside>}
        </>
      }
      nav={<Tabs label="Pages" items={PAGES.map((p) => ({ label: p.label, href: p.href === "/projects" ? (test ? "/projects/test" : p.href) : withTeam(p.href, selectedTeam), selected: p.href === "/projects" ? projects : pathname === p.href }))} />}
      menuControls={!projects && (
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
        <Container>
          <p className="pt-4 text-[14px] wrap-anywhere md:hidden">{group?.label ?? "All teams"}</p>
        </Container>
      )}
      {projects || pathname === "/machine" ? (
        children
      ) : (
        <div className="py-8">
          <Container>{children}</Container>
        </div>
      )}
    </AppShell>
  );
}
