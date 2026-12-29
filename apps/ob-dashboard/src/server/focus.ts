import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { providedStore } from "../../provided-store.ts";
import { groupSearch, type GroupSearch } from "../components/GroupPicker.tsx";
import { focusIdentity, focusView, type FocusView } from "./focus-view.ts";
import { requestSession } from "./jasper/session.ts";

export const getFocus = createServerFn({ method: "GET" })
  .validator((data: GroupSearch | undefined) => groupSearch(data ?? {}))
  .handler(async ({ data }): Promise<FocusView> => {
    setResponseHeader("Cache-Control", "private, no-store");
    const session = await requestSession();
    const identity = focusIdentity(session && !session.smoke ? session.person : undefined, process.env);
    return identity ? focusView(await providedStore(), identity, new Date(), data) : { state: "unavailable" };
  });
