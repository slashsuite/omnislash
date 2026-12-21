import type { Store } from "../../../../cli/src/db/store.ts";
import { defaultMasterKey, getSecret } from "../../../../cli/src/secrets.ts";
import type { SigningKeys } from "../../../../cli/src/snapshot-signature.ts";

// Called only by server-side signing handlers. OAuth startup does not need this key.
export async function loadSigningKey(store: Store, masterKey = defaultMasterKey()): Promise<SigningKeys | null> {
  try {
    const key = await getSecret(store, "jasper-signing-key", masterKey.get());
    return key?.trim() ? { active: "v1", keys: new Map([["v1", key]]) } : null;
  } catch {
    return null;
  }
}
