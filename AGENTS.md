# Agent instructions for OmniSlash

A pull request that changes what the product does, where it runs or its licence also updates
`FACTS.md` in the same pull request. It bumps the "Checked against" line to the short sha of the
`main` commit the facts were checked against, and to the date of the change.

Commits and pull requests carry no attribution line: no `Co-Authored-By` trailer and no AI or tool
credit in the commit message or the pull request body.

For the two documentation topics linked at the end of `FACTS.md`, edit only the owning
[project fragment](docs/project-facts/README.md). Review it whenever its app README changes,
then refresh its SHA-256 and run `bun test scripts/project-facts.test.ts`. Print the full view
with `bun scripts/project-facts.ts`. The root rule above still applies to every product change.

## Gate

`gate.json` runs moon, the state-machine and workflow checks, the tracker ref check and `bun run knip`. The separate `audit` workflow runs `bun run audit` daily at 05:37 UTC or on manual dispatch on main. Failures show in Actions without blocking pull requests. Run the same command locally at any time.

The tracker ref check (`scripts/check-refs.ts`) refuses a ticket ref in what a branch adds: refs new to an added line (editing a line that already carries one passes), added file names and its commit messages (merge commits are not read); the commit-msg hook checks each message and the required `gate` job checks the pull request title, which the `pr-title` workflow checks again on each edit. It also refuses a verdict line (`State:`, `Gate:` or `Visual:` at a line start) in a commit message and, with `--body` in those same two CI jobs, in the pull request body, which is not read for refs; a Dependabot body is skipped, and no `refs-allowed` comment excuses a verdict line. Record the verdict with `ob spinoff state`. Use a generic example such as `APP-12` in a fixture. A fixture that must name a real project prefix, such as a routing test that maps a ref to its project, ends each such line with a `refs-allowed` comment (`// refs-allowed`, `# refs-allowed` or `<!-- refs-allowed -->`); the check skips the line and counts it. File names under `test/` or `docs/` are read in any case, with or without a dash; elsewhere a name is refused only for an upper case prefix with a dash or two or more digits. When `origin/main` is missing the check says to run `git fetch origin main`.

`bun run audit` ignores esbuild GHSA-67mh-4wv8-2f99 (FL-162): the advisory affects only esbuild's dev `serve`, and the vulnerable 0.18.20 copy comes only through drizzle-kit 0.31.11 > @esbuild-kit/core-utils, which uses the transform API to load the config and never serves; OS-328 removes the ignore when drizzle-kit 1.0 is stable. The root `overrides` pin glob 14.0.7 and minimatch 11.0.10 for minimatch GHSA-g3hv-75wg-m249 (FL-163) and GHSA-3924-r96c-gp9w. They also pin ws 8.23.0 for GHSA-37g9-w4hg-h9qr, because @cloudflare/vite-plugin and miniflare require exact older 8.x copies; drop it once both allow 8.23.0 or later.
