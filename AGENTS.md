# Agent instructions for OmniSlash

A pull request that changes what the product does, where it runs or its licence also updates
`FACTS.md` in the same pull request. It bumps the "Checked against" line to the short sha of the
`main` commit the facts were checked against, and to the date of the change.

Commits and pull requests carry no attribution line: no `Co-Authored-By` trailer and no AI or tool
credit in the commit message or the pull request body.

## Gate

`gate.json` runs moon, the state-machine and workflow checks, `bun run knip` and `bun run audit`.

`bun run audit` ignores esbuild GHSA-67mh-4wv8-2f99 (FL-162): the advisory affects only esbuild's dev `serve`, and the vulnerable 0.18.20 copy comes only through drizzle-kit 0.31.11 > @esbuild-kit/core-utils, which uses the transform API to load the config and never serves; OS-328 removes the ignore when drizzle-kit 1.0 is stable. The root `overrides` pin glob 14.0.7 and minimatch 11.0.8 for minimatch GHSA-g3hv-75wg-m249 (FL-163). They also pin ws 8.23.0 for GHSA-37g9-w4hg-h9qr, because @cloudflare/vite-plugin and miniflare require exact older 8.x copies; drop it once both allow 8.23.0 or later.
