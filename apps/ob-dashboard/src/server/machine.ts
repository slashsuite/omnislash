import { createServerFn } from "@tanstack/react-start";
import type { MachineView } from "../lib/machine.ts";
import { machineView } from "./machine-view.ts";

// OS-165: the Machine page's one read (server/machine-view.ts). This module exports only the server fn, so the client
// bundle carries no server code (OS-317).
export const getMachine = createServerFn({ method: "GET" }).handler(async (): Promise<MachineView> => await machineView());
