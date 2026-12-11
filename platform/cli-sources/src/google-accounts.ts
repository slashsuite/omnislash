// Google accounts ob can read mail from. The personal account keeps secret `google` as it always had;
// every other account `<name>` keeps its token in secret `google-account-<name>`. The prefix is longer
// than `google-` because `google-client-id` and `google-client-secret` are ordinary secrets, not accounts.
// The account list is read from the secret names alone: no setting holds it.
import { listSecrets } from "../../../apps/cli/src/secrets.ts";
import type { Store } from "../../../apps/cli/src/db/store.ts";
import { UsageError } from "../../../apps/cli/src/errors.ts";

export const PERSONAL_ACCOUNT = "personal";
export const GOOGLE_ACCOUNT_SECRET_PREFIX = "google-account-";
const ACCOUNT_NAME = /^[a-z][a-z0-9-]{0,30}$/;

/** The secret that holds an account's token: `google` for personal, `google-account-<name>` otherwise. */
export function googleSecretName(account: string = PERSONAL_ACCOUNT): string {
  return account === PERSONAL_ACCOUNT ? "google" : GOOGLE_ACCOUNT_SECRET_PREFIX + account;
}

/** The account a secret name stands for, or null when it is not an account's token. */
export function accountOfSecret(name: string): string | null {
  if (name === "google") return PERSONAL_ACCOUNT;
  if (!name.startsWith(GOOGLE_ACCOUNT_SECRET_PREFIX)) return null;
  const account = name.slice(GOOGLE_ACCOUNT_SECRET_PREFIX.length);
  return ACCOUNT_NAME.test(account) && account !== PERSONAL_ACCOUNT ? account : null;
}

/** Refuse a name that is not a valid account name (usage error). Returns it unchanged. */
export function assertAccountName(name: string): string {
  if (!ACCOUNT_NAME.test(name)) {
    throw new UsageError(`--account '${name}' is not an account name: lowercase letters, digits and '-', starting with a letter, at most 31 characters`);
  }
  return name;
}

/** Every account with a stored token: `personal` first when secret google exists, then the others by name. */
export async function listGoogleAccounts(store: Store): Promise<string[]> {
  const found = (await listSecrets(store)).map((s) => accountOfSecret(s.name)).filter((a): a is string => a !== null);
  const others = found.filter((a) => a !== PERSONAL_ACCOUNT).sort();
  return found.includes(PERSONAL_ACCOUNT) ? [PERSONAL_ACCOUNT, ...others] : others;
}

/** The usage error for an account with no stored token: names the ones found and the sign-in command. */
export function unknownAccountError(name: string, accounts: string[]): UsageError {
  const known = accounts.length > 0 ? accounts.join(", ") : "none";
  return new UsageError(
    `no Google account '${name}' (accounts found: ${known}). Sign it in with \`ob google auth --account ${name}\``,
  );
}

/**
 * Check `name` is a signed-in account and return it. `personal` always passes, so a personal account
 * that still reads the legacy token file works as before; any other name needs its secret.
 */
export async function resolveGoogleAccount(store: Store, name: string): Promise<string> {
  assertAccountName(name);
  if (name === PERSONAL_ACCOUNT) return name;
  const accounts = await listGoogleAccounts(store);
  if (!accounts.includes(name)) throw unknownAccountError(name, accounts);
  return name;
}

/** Drafts and sends never pick an account themselves: `--account` is required, `personal` included. */
export async function requireGoogleAccount(store: Store, name: string | undefined, sub: string): Promise<string> {
  if (!name) throw new UsageError(`gmail ${sub} requires --account <name> (it never picks an account for you)`);
  return resolveGoogleAccount(store, name);
}
