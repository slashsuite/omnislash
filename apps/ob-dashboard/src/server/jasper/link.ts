import { createServerFn } from "@tanstack/react-start";
import { openLink } from "../../../../cli/src/jasper-link.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { providedStore } from "../../../provided-store.ts";
import { getJasperSession } from "./session.ts";

export const getJasperLink = createServerFn()
  .validator((token: string) => typeof token === "string" ? token : "")
  .handler(async ({ data }) => {
    const person = await getJasperSession();
    if (!person) return null;
    const store = await providedStore();
    return openLink(store, staffDirectoryFor(store), data, person.email);
  });
