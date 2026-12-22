import { useNavigate, useRouterState } from "@tanstack/react-router";
import { AppShell, AppShellBrand, Container, Select, Tabs } from "@slashsuite/ui-react";
import { type ChangeEvent, type ReactNode, useEffect } from "react";
import { LiveBadge } from "../../../../platform/dashboard-kit/src/components/LiveBadge.tsx";
import type { ProjectGroup } from "../../../../platform/dashboard-kit/src/server/groups.ts";
import { AlertBell } from "./AlertBell.tsx";

// OB-2207: the OB dashboard's header: the app name (the way home), the page nav, then the team filter, the alert
// bell and the live badge. OS-24 (OB-2199 step 8): the nav lists only the pages that exist; OS-25 added Queue and
// OS-27 Timeline, and OS-308 Overview. Below `md` AppShell moves the nav into its Menu, so every page stays reachable
// on a phone. Projects sits right after Home and always links to bare /projects: its pages have their own sign-in and
// workspaces, so the team filter does not travel there, and RootLayout renders them without this frame.
const PAGES = [
  { label: "Home", href: "/" },
  { label: "Projects", href: "/projects", keepsTeam: false },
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
    // 0.11 sets running text at 1rem; the OB dashboard keeps the 14px step, as the dashboard does.
    // The header bleeds edge to edge on every page, so the page nav (Projects included) keeps its row on a desktop
    // instead of folding into the Menu inside the 72rem column. Every page but /machine puts its content back in the
    // standard Container with the shell's own vertical padding; the machine's graph is wider than the column, so
    // /machine takes the whole width (MachinePage pads the rest).
    <AppShell
      density="compact"
      bleed="full"
      brand={<AppShellBrand logo={<img src="/omnislash-logo-light.svg" alt="" />} label="OmniSlash" href={withTeam("/", selectedTeam)} />}
      nav={<Tabs label="Pages" items={PAGES.map((p) => ({ label: p.label, href: "keepsTeam" in p ? p.href : withTeam(p.href, selectedTeam), selected: pathname === p.href }))} />}
      controls={
        <>
          <Select
            aria-label="Team"
            size="sm"
            value={selectedTeam}
            onChange={onTeamChange}
            items={[{ value: ALL_TEAMS, label: "All teams" }, ...groups.map((g) => ({ value: g.id, label: g.label }))]}
          />
          <AlertBell team={selectedTeam || undefined} />
          <LiveBadge />
        </>
      }
    >
      {pathname === "/machine" ? (
        children
      ) : (
        <div className="py-8">
          <Container>{children}</Container>
        </div>
      )}
    </AppShell>
  );
}
