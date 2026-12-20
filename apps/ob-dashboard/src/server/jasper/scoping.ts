import { releaseWorkspace } from "../../../../cli/src/release-intake.ts";
import { createServerFn } from "@tanstack/react-start";
import { providedStore } from "../../../provided-store.ts";
import { scopingFor } from "./scoping-facts.ts";
import { getJasperSession } from "./session.ts";

const input = (d: { initiative: string; release: string }) => {
  if (!d || typeof d.initiative !== "string" || typeof d.release !== "string") throw new Error("initiative and release required");
  return { initiative: d.initiative, release: d.release };
};

/** The Scoping page's data. A server function is also an HTTP endpoint, so it checks the session itself. */
export const getScoping = createServerFn({ method: "GET" })
  .validator(input)
  .handler(async ({ data }) => {
    const person = await getJasperSession();
    if (!person?.staff) return { signedIn: false } as const;
    const store = await providedStore();
    const workspace = await releaseWorkspace(store, data.initiative, data.release);
    if (!workspace) return { signedIn: true, view: null } as const;
    return { ...await scopingFor(store, person, data.initiative, data.release), workspace };
  });
