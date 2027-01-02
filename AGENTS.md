# Agent instructions for OmniSlash

## Gate

Fetch `origin/main` before checking refs. Run [gate.json](gate.json) in order from the worktree root with its environment settings: Moon, state-machine export, workflow checks, tracker refs and Knip. Require the hosted `gate` check on the exact PR head. The gate runs the Rust comment policy across every tracked JavaScript and TypeScript source file, including in affected mode. Run `bun run lint` to check comments and Moon lint, or `bun run lint:fix` to apply the safe comment fixes and run lint. The comment policy requires Rust 1.99.1.

The [tracker check](scripts/check-refs.ts) rejects new refs in added lines, added paths and non-merge commit messages, plus refs in PR titles. Path matching ignores case and the separator under `test/` and `docs/`. Elsewhere it requires either two or more digits or an uppercase prefix with a dash. Use synthetic fixture refs. If a fixture needs a real project prefix, end each affected line with a `refs-allowed` comment.

Keep lines starting with `State:`, `Gate:` or `Visual:` out of commit messages and PR titles and bodies. The gate and title workflow check bodies for verdicts only and skip Dependabot bodies. Comment markers cannot exempt verdicts. Record verdicts with `ob spinoff state`.

The [audit workflow](.github/workflows/audit.yml) runs `bun run audit` on main daily and on manual dispatch, outside the PR gate. Remove the esbuild exception when drizzle-kit reaches stable 1.0. Retire the glob and minimatch overrides when unpinned resolution uses patched versions. Retire the ws override when both the Cloudflare Vite plugin and Miniflare allow a patched release.

## Facts

Product behavior, hosting or licence changes update [FACTS.md](FACTS.md) in the same PR. Set “Checked against” to the short SHA of the main commit checked and the date of the change. For linked topics edit only the [owning fragment](docs/project-facts/README.md). When its app README changes, verify the fragment, refresh its SHA-256 and run `bun test scripts/project-facts.test.ts`.

## Landing

Squash-merge through a PR with a Conventional Commit subject. Keep AI and tool credit and `Co-Authored-By` trailers out of commits and PRs. Never commit secrets. For main rollout or recovery, follow the [deploy procedure](ops/deploy/README.md).
