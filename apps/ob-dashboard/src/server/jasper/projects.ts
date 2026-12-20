import { validateWorkspace } from "./workspace.ts";
import { createServerFn } from "@tanstack/react-start";
import { providedStore } from "../../../provided-store.ts";
import { getJasperSession } from "./session.ts";
import { projectsHome } from "./projects-home.server.ts";
export type { ProjectsHome } from "./projects-home.server.ts";

export const getProjectsHome = createServerFn({ method: "GET" }).validator(validateWorkspace).handler(async ({ data }) => {
  if (!(await getJasperSession())?.staff) return null;
  return projectsHome(await providedStore(), undefined, data);
});
