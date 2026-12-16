import { createServerFn } from "@tanstack/react-start";
import type { MachineView } from "../lib/machine.ts";
import { machineView } from "./machine-view.ts";

// OS-165: the Machine page's one read (server/machine-view.ts). This module exports only the server fn, so the client
// bundle carries no server code (OS-317).
export const getMachine = createServerFn({ method: "GET" })
  .validator((d: { team?: string | undefined } | undefined) => {
    if (d?.team !== undefined && typeof d.team !== "string") throw new Error("team must be a string");
    return { team: d?.team || undefined };
  })
  .handler(async ({ data }): Promise<MachineView> => await machineView(data));
