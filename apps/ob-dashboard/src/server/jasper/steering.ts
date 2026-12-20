import { createServerFn } from "@tanstack/react-start";
import { today } from "../../../../cli/src/commands/standup.ts";
import { AppError, UsageError } from "../../../../cli/src/errors.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { recordSteering, steeringList, type SteeringInput } from "../../../../cli/src/steering.ts";
import { providedStore } from "../../../provided-store.ts";
import { getJasperSession } from "./session.ts";

export const getSteering = createServerFn({ method: "GET" }).handler(async () => {
  if (!await getJasperSession()) return null;
  return steeringList(await providedStore());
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
