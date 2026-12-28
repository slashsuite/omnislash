import { useMatches } from "@tanstack/react-router";

/** A release key names its workspace even when the release is missing or inaccessible. */
export const useTestWorkspace = () => useMatches({ select: matches => matches.some(({ routeId, params }) =>
  routeId.startsWith("/projects/test/") || ("initiative" in params && params.initiative.startsWith("TEST-"))
) });
