import { defaultParseSearch, useMatches } from "@tanstack/react-router";

type Match = { routeId: string; params: Record<string, unknown> };
const releaseRoute = "/projects/releases/$initiative/$release";

// TanStack has already decoded route params. Never decode a second time or
// infer a workspace from a preference, a query parameter or an incident token.
export function workspaceScope(matches: readonly Match[], pathname: string) {
  const release = matches.find(match => match.routeId === releaseRoute);
  if (release) {
    const { initiative, release: name } = release.params;
    if (typeof initiative !== "string" || typeof name !== "string" ||
      !/^(TEST|PRJ)-[0-9]+$/.test(initiative) || !/^R[1-9][0-9]*$/.test(name)) return "invalid";
    return initiative.startsWith("TEST-") ? "test" : "live";
  }
  if (matches.some(match => match.routeId.startsWith("/projects/test/"))) return "test";
  if (/^\/projects\/(test|releases)(\/|$)/i.test(pathname)) return "invalid";
  return "live";
}

export const useTestWorkspace = () => useMatches({ select: matches =>
  workspaceScope(matches, matches.at(-1)?.pathname ?? "") === "test" });

export const unavailable = "/projects/test/unavailable";
const destinations = {
  home: ["Home", "/"], queue: ["Queue", "/queue"], focus: ["Today’s Focus", "/focus"],
  timeline: ["Timeline", "/timeline"], alerts: ["Alerts", "/alerts"], overview: ["Overview", "/overview"],
  tokens: ["Tokens", "/tokens"], models: ["Models", "/models"], machine: ["Machine", "/machine"],
  schedules: ["Schedules", "/schedules"], ticket: ["Ticket details", "/queue"], incident: ["Incident", "/projects"],
} as const;

export function unavailablePage(value: unknown) {
  if (typeof value !== "string" || !Object.hasOwn(destinations, value)) return;
  const key = value as keyof typeof destinations;
  const [label, live] = destinations[key];
  return { key, label, live };
}

export function unavailableFromSearch(search: string) {
  const parsed = defaultParseSearch(search);
  return unavailablePage("page" in parsed ? parsed.page : undefined);
}

export function testDestination(path: string) {
  const key = path.startsWith("/tickets/") ? "ticket" : path.startsWith("/projects/l/") ? "incident"
    : path === "/" ? "home" : path.slice(1);
  const page = unavailablePage(key);
  return page ? unavailable + "?page=" + page.key : "/projects/test";
}

export function switchDestination(pathname: string, search: string, test: boolean) {
  const path = pathname.toLowerCase().replace(/\/$/, "") || "/";
  if (test && path === unavailable) return unavailableFromSearch(search)?.live ?? "/projects";
  const base = test ? "/projects/test" : "/projects";
  const other = test ? "/projects" : "/projects/test";
  const suffix = path.slice(base.length);
  if (path.startsWith(base) && ["", "/my-work", "/steering", "/requests/new"].includes(suffix)) return other + suffix;
  if (path.startsWith("/projects/releases/")) return other;
  return test ? "/projects" : testDestination(path);
}
