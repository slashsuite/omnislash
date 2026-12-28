import { createServerFn } from "@tanstack/react-start";
import { providedStore } from "../../../provided-store.ts";
import { requestSession } from "./session.ts";
import { releaseActivity } from "./release-activity.server.ts";

export const getReleaseActivity = createServerFn({ method: "GET" })
  .validator((data: { initiative: string; release: string; older?: number }) => {
    if (typeof data?.initiative !== "string" || typeof data.release !== "string")
      throw new Error("initiative and release required");
    const { older } = data;
    if (older !== undefined && (!Number.isSafeInteger(older) || older < 1))
      throw new Error("Invalid activity cursor");
    return { initiative: data.initiative, release: data.release, older };
  })
  .handler(async ({ data }) => {
    const session = await requestSession();
    return releaseActivity(await providedStore(), session, data.initiative, data.release, data.older);
  });
