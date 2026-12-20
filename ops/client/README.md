# Install the OmniSlash client

Use a trusted checkout at a release tag or commit on Linux or macOS. Keep it in
place while you use the client. You need Bash 3.2 or newer and Bun on PATH at
least as new as the checkout's `.bun-version`. From the checkout root, install
the locked dependencies first. Choose a user-owned bin directory already on
PATH and an existing rules directory outside the checkout.

```bash
bun install --frozen-lockfile
bash ops/client/install.sh "$HOME/.local/bin" "$HOME/project rules"
"$HOME/.local/bin/ob" --help
```

The installer creates the bin directory if needed and writes only its `ob`
launcher. It records absolute paths and runs Bun from the caller's PATH.
Put each project's rules in `<rules directory>/<project>/AGENTS.md`.
Check them with `ob project rules <project>`. A nonempty `OB_REPOS_DIR`
overrides the installed directory for that call. Neither the home pointer nor
`OMNISLASH_REPOS_DIR_FILE` selects rules through this launcher.

The installer leaves profiles, client settings, credentials, skills and
scheduled jobs alone. Existing client configuration still applies. No private
repository or plugin is required.

## Change or remove the launcher

- Check `type -a ob` and inspect the destination first. For an existing unrelated
  file or symlink, choose another directory or move the old launcher aside
  under an unused name in the same directory. Keep it for rollback.
- To update, prepare another checkout with the frozen install above and run
  its installer with the same two arguments. It replaces a launcher marked
  `# Managed by OmniSlash ops/client/install.sh` on line two by atomic rename.
  Rerun from the previous checkout with the previous arguments to roll back.
- To uninstall, verify the path is a regular file with that marker and no
  symlink, then remove just that file and restore any saved launcher.
  Check `type -a ob` again. Leave the checkout, rules and settings intact.

## Verification

On Linux, `bash -n ops/client/install.sh` and
`bun test platform/cli-core/test/client-install.test.ts` passed. The tests use
a disposable home and run the real help and rules commands from outside the
checkout. Repeat both commands on a macOS host to verify that platform separately.
