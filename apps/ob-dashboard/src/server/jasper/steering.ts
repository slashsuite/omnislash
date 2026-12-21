import { nearGate } from "./project-previews.server.ts";
import { validateWorkspace } from "./workspace.ts";
import { createServerFn } from "@tanstack/react-start";
import { today } from "../../../../cli/src/commands/standup.ts";
import { AppError, UsageError } from "../../../../cli/src/errors.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { recordSteering, steeringList, type SteeringInput } from "../../../../cli/src/steering.ts";
import { providedStore } from "../../../provided-store.ts";
import { getJasperSession, requestSession } from "./session.ts";

export const getSteering = createServerFn({ method: "GET" }).validator(validateWorkspace).handler(async ({ data }) => {
  try {
    const session = await requestSession();
    if (!session?.person.staff) return null;
    const store = await providedStore();
    const list = await steeringList(store, data);
    return { ...list, workspace: data, preview: list.rows.length ? null : await nearGate(store, session, data) };
  } catch {
    console.error("Jasper Steering read failed");
    return null;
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
      if (error instanceof AppError || error instanceof UsageError) return { ok: false, message: error.message } as const;
      throw error;
    }
  });
