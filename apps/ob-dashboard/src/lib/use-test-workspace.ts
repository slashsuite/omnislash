import { useMatches } from "@tanstack/react-router";

/** Whether the page shown belongs to the Test workspace of Projects. */
export const useTestWorkspace = () => useMatches({ select: matches => matches.some(({ routeId, loaderData }) =>
  routeId.startsWith("/projects/test/") ||
  (loaderData && typeof loaderData === "object" && "workspace" in loaderData && loaderData.workspace === "test")
) });
