import { createServerFn } from "@tanstack/react-start";
import { AppError, UsageError } from "../../../../cli/src/errors.ts";
import { createRequest, intakeView } from "../../../../cli/src/release-intake.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { providedStore } from "../../../provided-store.ts";
import { getJasperSession } from "./session.ts";

export const getIntake = createServerFn()
  .validator((data: { initiative: string; release: string }) => data)
  .handler(async ({ data }) => {
    const person = await getJasperSession();
    if (!person) return null;
    const store = await providedStore();
    return intakeView(store, staffDirectoryFor(store), person.personId, data.initiative, data.release);
  });

export const createJasperRequest = createServerFn({ method: "POST" })
  .validator((data: Parameters<typeof createRequest>[3]) => data)
  .handler(async ({ data }) => {
    const person = await getJasperSession();
    if (!person) return null;
    const store = await providedStore();
    try {
      return await createRequest(store, staffDirectoryFor(store), person, data);
    } catch (error) {
      if (error instanceof AppError || error instanceof UsageError) return { error: error.message };
      throw error;
    }
  });

export const warning = "All staff can read requests. Leave out personal details. Jasper checks every save and may reject it or hold it for review.";
