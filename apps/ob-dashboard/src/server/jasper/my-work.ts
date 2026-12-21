import { createServerFn } from "@tanstack/react-start";
import { providedStore } from "../../../provided-store.ts";
import { myWork } from "./my-work.server.ts";
import { requestSession } from "./session.ts";
import { validateWorkspace } from "./workspace.ts";
export type { Work } from "./my-work.server.ts";

export const getMyWork = createServerFn({ method: "GET" }).validator(validateWorkspace).handler(async ({ data }) => {
  return myWork(await providedStore(), await requestSession(), data);
});
