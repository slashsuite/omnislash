import { validateWorkspace } from "./workspace.ts";
import { createServerFn } from "@tanstack/react-start";
import { providedStore } from "../../../provided-store.ts";
import { projectActions, validateActions } from "./project-actions.server.ts";
import { getJasperSession, requestSession } from "./session.ts";
import { projectsHome } from "./projects-home.server.ts";
export type { ProjectsHome } from "./projects-home.server.ts";

export const getProjectsHome = createServerFn({ method: "GET" }).validator(validateWorkspace).handler(async ({ data }) => {
  if (!(await getJasperSession())?.staff) return null;
  return projectsHome(await providedStore(), undefined, data);
});

export const getProjectActions = createServerFn({ method: "GET" }).validator(validateActions).handler(async ({ data }) => {
  const session = await requestSession();
  if (!session?.person.staff) return {};
  return projectActions(await providedStore(), session, data);
});
