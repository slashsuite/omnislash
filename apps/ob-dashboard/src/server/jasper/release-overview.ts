import { createServerFn } from "@tanstack/react-start";
import { providedStore } from "../../../provided-store.ts";
import { requestSession } from "./session.ts";
import { releaseOverview } from "./release-overview.server.ts";

export const getReleaseOverview = createServerFn({ method: "GET" })
  .validator((data: { initiative: string; release: string }) => {
    if (typeof data?.initiative !== "string" || typeof data.release !== "string")
      throw new Error("initiative and release required");
    return { initiative: data.initiative, release: data.release };
  })
  .handler(async ({ data }) => {
    const session = await requestSession();
    return releaseOverview(await providedStore(), session, data.initiative, data.release);
  });
