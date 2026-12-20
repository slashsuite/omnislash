import { expect, test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { staffAdmin, staffDirectoryFor } from "../../../apps/cli/src/staff-admin.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";

test(
  "Postgres staff directory follows domain changes and resolves listed roles",
  async () => {
    const lease = await leaseRealPgDb();
    const store = await openStore({
      kind: "postgres",
      connection: lease.options as unknown as Record<string, unknown>,
    });
    try {
      const admin = staffAdmin(store);
      const directory = staffDirectoryFor(store);
      const by = "ceo@example.com",
        email = "io@example.com";
      expect(await directory.employment(email)).toBe("unknown");
      await setConfig(store, "jasper_signin_domain", "example.com");
      expect(await directory.employment(email)).toBe("active");
      const ceo = await admin.bootstrapCeo({ email: by });
      const io = await admin.setRole({ by, role: "io", email });
      expect(await admin.list()).toEqual({
        roles: [ceo, io],
        projectRoles: [],
        grants: [],
        directory: {
          reader: "domain",
          state: "off",
          detail:
            "Workspace directory reader off: no jasper-directory-key secret. Employment comes from the sign-in domain.",
        },
      });
      expect(await admin.resolve({ email })).toEqual({
        email,
        session: false,
        companyRoles: ["io"],
        roles: ["io"],
        accountable: email,
      });
      await setConfig(store, "jasper_signin_domain", "other.example.com");
      expect(await admin.resolve({ email })).toBeNull();
    } finally {
      await store.close?.();
    }
  },
  spawnBudget(3),
);
