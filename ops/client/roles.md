# Install role skills with the standalone client

Use a trusted Git checkout with symlink support and the Bash, Bun and locked
dependencies in [Install the OmniSlash client](README.md). Keep the checkout
at `~/dev/omnislash` or point that unused path at it with a directory symlink.
Doctor discovers the checkout separately from the launcher. A configured
`repo_checkouts` path or a team checkout can take precedence.

The site supplies `demo/AGENTS.md` and `demo/verify/README.md` under an
independent rules directory. Substitute your project slug and directory below.
Keep those files private. Start with initialized provider homes. Missing homes
are skipped. For a rehearsal without touching your profiles, run
`bun test platform/cli-core/test/client-roles.test.ts` from the checkout.
It uses temporary homes, local SQLite and sample rules.

## Inspect before changing profiles

Save the current launcher and its checkout and rules paths. Pause profile edits
and make a private backup of each existing profile, preserving symlinks as
links, including broken ones. Record absent paths and current link targets.
Check the skill directories themselves for redirects to shared locations.
Include these paths in the backup inventory.

- Claude uses `~/.claude/skills`.
- Codex uses `${CODEX_HOME:-$HOME/.codex}/skills`.
- Antigravity uses `~/.gemini/config/skills` and `~/.gemini/config/skills.json`.

From the selected checkout, use a fresh local database for this session.
API discovery happens before SQLite selection. A nonempty `OMNISLASH_API`
wins, followed by the servers file and then the API URL file. Export an
explicit empty value so Bun cannot refill it from `.env`, and redirect both
files to absent paths. Run from the fresh directory to avoid checkout dotenv
settings. These overrides apply only inside the subshell.

```bash
(
  set -eu
  unset OB_REPOS_DIR
  rules="$HOME/project rules"
  client="$HOME/.local/bin/ob"
  bash ops/client/install.sh "$HOME/.local/bin" "$rules"
  scratch=$(mktemp -d)
  echo "Scratch directory: $scratch"
  cd "$scratch"
  export OMNISLASH_API="" OB_SERVERS_FILE="$PWD/absent-servers"
  export OMNISLASH_API_URL_FILE="$PWD/absent-url"
  export OB_REMOTE=0 OMNISLASH_STORE=sqlite OMNISLASH_DB_CREATE=1
  export OMNISLASH_DB="$PWD/client.sqlite"
  "$client" project rules demo --json
  cat "$rules/demo/verify/README.md"
  "$client" skills doctor --json
)
```

Check the returned rules against the site's file. Read the verification guide
separately. Confirm each provider's `skills` resolves to this checkout's
`skills` directory and `link` names the intended destination. Inspect `links`
for previous Claude installations. Stop on unexpected targets, unreadable
configuration, missing policy or conflicts. Doctor processes the whole public
skill tree and can change other entries even when one conflicts. Keep unrelated
files in place. Move a collision aside only after confirming ownership and
saving it. Leave personal skills alone.

## Apply and verify

Repeat the block with `"$client" skills doctor --fix --json` as its last
command. Repeat once more to check stability. Remove only the scratch
directories created above when finished. Check JSON even on exit zero.

- Expect `claude`, `codex` and `agyLinks` to report `linked`, empty `pending`
  and `conflicts`, and all six names in `names`. Expect `antigravity` to report
  `linked` with one entry for this skills path and prior entries intact.
- For each directory above, check each link with `(cd "$dir/$name" && pwd -P)`.
  It should resolve to the selected physical checkout under `skills/$name`
  and contain the matching `SKILL.md`. Check `ob-architect`, `ob-muse`,
  `ob-sentinel`, `ob-spinoff`, `ob-land` and `ob-skeptical-review`.
- The first three disable model invocation. Their `agents/openai.yaml` files
  must set `policy.allow_implicit_invocation` to `false`. Update an incomplete
  checkout before retrying. Keep provider policy intact.

## Roll back

Compare against the saved inventory. Remove only newly installed links still
pointing to the recorded targets. Restore any replaced or retired links from
backup, including dangling links. Doctor can retire obsolete same-name links
into this checkout and the old Codex `omnislash` directory link. Links into
an older checkout can remain after switching. Inspect those before retiring
them. Restore saved collisions only at vacant paths. Remove just the newly
added Antigravity entry, preserving later edits and unrelated keys. Remove a
new registry file only if it still contains solely that addition. Follow the
[launcher rollback](README.md#change-or-remove-the-launcher), restore the
previous discovery path and rerun read-only doctor against the old checkout.

This checks installation on Linux. macOS host checks, plugin and T3 discovery,
timers and live role startup remain separate.
