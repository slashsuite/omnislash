import { nextStep } from "./messages.ts";
import { nearGate } from "./project-previews.server.ts";
import { validateWorkspace } from "./workspace.ts";
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { today } from "../../../../cli/src/commands/standup.ts";
import { AppError, UsageError } from "../../../../cli/src/errors.ts";
import { mayDecide, resolveActor } from "../../../../cli/src/staff.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { recordSteering, steeringList, type SteeringInput } from "../../../../cli/src/steering.ts";
import { providedStore } from "../../../provided-store.ts";
import { getJasperSession, requestSession } from "./session.ts";

export const getSteering = createServerFn({ method: "GET" }).validator(validateWorkspace).handler(
  ({ data }) => readSteering(data),
);

export const readSteering = createServerOnlyFn(async (
  data: "live" | "test",
  currentSession: typeof requestSession = requestSession,
  resolve: typeof resolveActor = resolveActor,
) => {
  try {
    const session = await currentSession();
    if (!session?.person.staff) return null;
    const store = await providedStore();
    const list = await steeringList(store, data);
    const directory = staffDirectoryFor(store);
    const { smoke } = session;
    const caller = { personId: session.person.personId };
    const rows = [];
    for (const row of list.rows) {
      async function allowed(decision: SteeringInput["move"]) {
        if (smoke || row.subState !== "steering") return false;
        try {
          const actor = await resolve(store, directory, caller, { releaseId: row.id, decision });
          return !!actor && mayDecide(actor, decision);
        } catch {
          return false;
        }
      }
      const [start, wait, ceo] = await Promise.all([allowed("start"), allowed("wait"), allowed("ceo")]);
      rows.push({ ...row, can: { start, wait, ceo } });
    }
    return { ...list, rows, today: today(), workspace: data, preview: list.rows.length ? null : await nearGate(store, session, data) };
  } catch {
    console.error("Jasper Steering read failed");
    return { kind: "failed" } as const;
  }
});

export const decideSteering = createServerFn({ method: "POST" })
  .validator((input: Omit<SteeringInput, "on">) => {
    if (!input || typeof input.releaseId !== "string" || !input.releaseId ||
      !["start", "wait", "ceo"].includes(input.move) || !Number.isSafeInteger(input.expectedN) || input.expectedN < 0 ||
      (input.nextReviewOn !== undefined && typeof input.nextReviewOn !== "string") ||
      (input.nextDeadline !== undefined && typeof input.nextDeadline !== "string")) throw new Error("Invalid steering decision");
    return input;
  })
  .handler(async ({ data }) => {
    const person = await getJasperSession();
    if (!person) return { ok: false, message: "Sign in to record a decision" } as const;
    const store = await providedStore();
    try {
      await recordSteering(store, { directory: staffDirectoryFor(store) }, { personId: person.personId },
        { ...data, on: today() });
      return { ok: true } as const;
    } catch (error) {
      if (error instanceof AppError || error instanceof UsageError) return { ok: false, message: nextStep(error.message) } as const;
      throw error;
    }
  });
