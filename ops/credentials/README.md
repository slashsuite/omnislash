# Verify a staged Linux service bundle

The site operator provisions each service from approved escrow through the site's secret manager. No access to another host is required. Keep site settings, private integration credentials, backups and generated files outside Git. Never put secret values in command arguments, shell history, logs or tickets.

1. Back up the current bundle and private unit settings in restricted, versioned escrow. Record which master key belongs with the database backup. Restore that **same existing master key** for migration. If missing, stop and recover it from escrow. A replacement cannot decrypt existing data. Never change it to rotate a bearer, database password or TLS key.
2. Stage files in a service-private directory (0700) under trusted parents. Install regular files owned by the service account with mode 0600, without symlinks. The public PEM certificate chain can be 0644 and must be readable by the account. Put the leaf first. Keep the staged directory stable throughout verification.
3. Have the manager supply the following absolute paths in a clean environment for each unit. Use the actual unit settings for the final check. Leave `OMNISLASH_PG_URL` entirely unset, even for deploy.

| Profiles | Setting | Contents |
| --- | --- | --- |
| All | `OMNISLASH_PG_URL_FILE` | Printable ASCII URI without BOM, optionally surrounded by spaces, tabs or line endings. Direct postgres or postgresql URL with a single ASCII hostname or IP address and database, no dot segments, optional port and only optional sslmode query. Use brackets around IPv6 hosts. Percent-encode UTF-8 data and reserved characters in credentials, including brackets and embedded @ signs. Encode @ in database names too. Deploy uses `/home/omnislash/.omnislash_pg_url`. |
| All | `OMNISLASH_MASTER_KEY_FILE` | Existing 32-byte key in base64. Deploy uses `/etc/omnislash/master.key`. |
| api, ob-web | `OMNISLASH_WEB_TLS_CERT`, `OMNISLASH_WEB_TLS_KEY` | Each unit's PEM chain and matching unencrypted private key |
| api | `OB_API_TOKEN_FILE` | Nonempty admin bearer, normally `/home/omnislash/.ob_api_token` |
| api, optional | `OB_API_TOKENS_FILE` | Scoped token JSON array from escrow, including hashes and grants |

If the API account already has `~/.ob_api_tokens.json`, explicitly set its absolute path to check and preserve those grants. Leaving the setting unset skips this check while the API can still load its default. To disable scoped access deliberately, point the API at a protected file containing `[]`. Review grants before switching. Supply private integration settings separately through the site manager and restrict them to units that need them.

From the installed checkout, run each command as its service account with its corresponding environment. Disable Bun's transpiler disk cache to avoid runtime cache writes.

```sh
export BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
bun --no-env-file ops/credentials/check.ts api
bun --no-env-file ops/credentials/check.ts ob-web
bun --no-env-file ops/credentials/check.ts deploy
```

Require silent exit 0 for all three. On failure, stop and investigate the named field privately. A TLS key error can indicate a mismatch. The checker reads only explicit paths and makes no network requests. Format and pairing checks cannot prove decryption, database connectivity, certificate trust or integration access. Verify those separately against isolated restored data before cutover.

For a planned rotation, stage the replacement alongside the target on the same filesystem and check it first. Have the manager atomically rename it into place, recheck the installed paths, reload affected services (restart the API for the admin token) and update dependent clients. Confirm the replacement works and the retired bearer has no remaining access before retiring old credentials. On failure, stop the switch, restore the prior bundle and settings from escrow atomically per file while services are stopped, coordinate any upstream rollback, recheck and restart with the previous client configuration. Never reinstate a compromised credential.
