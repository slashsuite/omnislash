import { nextStep } from "./messages.ts";
import { createServerFn } from "@tanstack/react-start";
import { AppError, UsageError } from "../../../../cli/src/errors.ts";
import { popiaView, reviewPopia } from "../../../../cli/src/popia-review.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { providedStore } from "../../../provided-store.ts";
import { requestSession } from "./session.ts";

export const getPopia = createServerFn()
  .validator((data: { initiative: string; release: string }) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    if (!session) return null;
    const store = await providedStore();
    try {
      return await popiaView(store, staffDirectoryFor(store), session.person.personId, data);
    } catch (error) {
      if (error instanceof AppError || error instanceof UsageError) return { error: error.message };
      throw error;
    }
  });

export const saveJasperPopia = createServerFn({ method: "POST" })
  .validator((data: Parameters<typeof reviewPopia>[3]) => data)
  .handler(async ({ data }) => {
    const session = await requestSession();
    if (!session?.person.staff || session.smoke) return null;
    const store = await providedStore();
    try {
      await reviewPopia(store, staffDirectoryFor(store), session.person, data);
      return { saved: true } as const;
    } catch (error) {
      if (error instanceof AppError || error instanceof UsageError) return { error: nextStep(error.message) };
      throw error;
    }
  });
