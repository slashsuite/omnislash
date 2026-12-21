import { createHash } from "node:crypto";
import type { Store } from "../../../../cli/src/db/store.ts";
import { AppError } from "../../../../cli/src/errors.ts";
import { defaultMasterKey, getSecret } from "../../../../cli/src/secrets.ts";
import type { SigningKeys } from "../../../../cli/src/snapshot-signature.ts";

export async function loadSigningKey(store: Store, masterKey = defaultMasterKey()): Promise<SigningKeys | null> {
  let key: string | null;
  try {
    key = await getSecret(store, "jasper-signing-key", masterKey.get());
  } catch {
    throw new AppError("Cannot read the Jasper signing key");
  }
  if (!key?.trim()) return null;
  const active = createHash("sha256").update(key).digest("hex");
  return { active, keys: new Map([[active, key]]) };
}
