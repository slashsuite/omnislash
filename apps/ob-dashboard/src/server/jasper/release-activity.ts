import { createServerFn } from "@tanstack/react-start";
import { providedStore } from "../../../provided-store.ts";
import { requestSession } from "./session.ts";
import { releaseActivity } from "./release-activity.server.ts";

export const getReleaseActivity = createServerFn({ method: "GET" })
  .validator((data: { initiative: string; release: string; older?: { ts: string; id: number } }) => {
    if (typeof data?.initiative !== "string" || typeof data.release !== "string")
      throw new Error("initiative and release required");
    const { older } = data;
    if (older !== undefined && (!older || !Number.isSafeInteger(older.id) || older.id < 1 || typeof older.ts !== "string"
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(older.ts) || !Number.isFinite(Date.parse(older.ts))))
      throw new Error("Invalid activity cursor");
    return { initiative: data.initiative, release: data.release, older: older && { ts: older.ts, id: older.id } };
  })
  .handler(async ({ data }) => {
    const session = await requestSession();
    return releaseActivity(await providedStore(), session, data.initiative, data.release, data.older);
  });
