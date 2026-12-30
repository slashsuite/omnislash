---
name: ob-new-project
description: Scaffold a new project on the OmniSlash standard stack (Bun, TanStack Start, Cloudflare, Drizzle, Tailwind, Oxlint, Vitest, Playwright), create its private GitHub repo once the lead confirms, register it with `ob project add`, and connect the Architect. Also use to register or wire an existing repository without scaffolding. Use when asked to start a new project, new repo or new app through the architect. Not for a Projects PRJ request (ob-project-create); ask when the request could mean either.
---

Follow [team and communication rules](../ob-cli/team.md).

# New project on the standard stack

**Existing repository:** go directly to [connect an existing repository](existing-repo.md) from step 0. Skip scaffolding and GitHub creation. For a Projects intake request use [Projects intake](../ob-project-create/SKILL.md).

[`STANDARD-STACK.md`](STANDARD-STACK.md) (`<your OmniSlash checkout>/skills/ob-new-project/STANDARD-STACK.md`)
is the standard. [`template/`](template/) holds the files that implement it. Read the standard
first. This skill is the procedure and does not restate it.

A **new app inside OmniSlash** (`apps/<name>`) follows steps 1 to 3 on its ticket's `wt` branch. It also
needs a `moon.yml` with `typecheck` / `lint` / `test` / `build` tasks, its id in `.moon/workspace.yml`
(so the moon land gate sees it), and `tags: ['ob-ts']` when it imports `apps/cli`, `platform/*` or
`domains/*` (so a change anywhere in the repo busts its cache; `.moon/tasks/ob-ts.yml`). It skips steps 4 to 6.

## 1. Pin the name and shape

Ask for anything not given: the name (kebab-case), the team it belongs to (every project is in one team; `ob t3 team list` names them; for a new team, settle its name, icon and display name here, and step 5 creates it), the `ob` kind (`side` / `home` / `personal` /
`business`), and whether it is a web app or a CLI/library (see the standard). Check that
`~/dev/<team>/<name>` is free and that the name is not in `ob project list`.

Done when: the name, team, kind and shape are settled and the path is free.

## 2. Scaffold locally

```bash
mkdir -p ~/dev/<team> && cd ~/dev/<team>
CREATE_CLOUDFLARE_TELEMETRY_DISABLED=1 bun create cloudflare@latest <name> \
  --framework=tanstack-start --platform=workers --no-deploy --no-git --no-open < /dev/null
cd <name>
```

C3 delegates to the TanStack CLI, which brings Tailwind, React devtools and a demo app. For a
CLI/library, use `bun init` instead and take only the non-web files below.

Then:

1. **Drop the demo.** `rm -rf src/components src/routes/about.tsx`, then
   `bun remove @tanstack/react-devtools @tanstack/react-router-devtools @tanstack/devtools-vite @tailwindcss/typography`.
   Its code fails the anti-slop lint, and the template replaces what remains.
2. **Copy the template.** `cp -r <your OmniSlash checkout>/skills/ob-new-project/template/. .`, then
   replace `__NAME__` in `src/routes/index.tsx`. Merge `package.scripts.json` into `package.json`'s
   `scripts` (replacing them), delete `package.scripts.json`, and drop the `pnpm` block. The copy brings `bunfig.toml` (isolated linker
   and global store, see STANDARD-STACK.md); run `rm -rf node_modules && bun install` so the layout matches it.
3. **Add the tools.**
   `bun add drizzle-orm` and
   `bun add -d typescript@latest drizzle-kit oxlint oxlint-tsgolint oxfmt vitest @playwright/test`,
   then `bunx playwright install chromium`. TypeScript must be 7+ for type-aware lint.
4. **Generate the first migration:** `bun run db:generate` writes `drizzle/0000_*.sql` for the
   `accounts` table, including its `is_smoke` column. The D1 binding (with
   `"migrations_dir": "drizzle"`) is added by the first deploy ticket, not here.
5. **Payments.** Keep `src/payments/` only if the project takes money. Otherwise delete it; the
   first payments ticket copies it back from the template, because every charge must go through it.
6. **Format once:** `bun run format`.
7. **`.gitignore`:** append `test-results/` and `playwright-report/` (C3 already covers
   `.wrangler`, `.dev.vars*`, `dist`).
8. **`AGENTS.md`:** write it to [repository setup](existing-repo.md) step 1's sections. The gate section
   links the standard's gate. Document only public contribution and release conventions there. In the configured private project rules record the `ob` tracker and branch, PR and squash-merge procedure via `ob-land` (never by the Builder). Include a "Browser test runs take the `cpu:browser` lease"
   section: every local browser run is `ob lease run cpu:browser -- <command>`, naming this repo's `test:e2e` and any Storybook
   command, so the first local browser run already waits for the machine-wide slot.
9. `git init -b main`, `git add -A`, first commit.

Done when the standard's full gate passes from the repo (typecheck, lint, format:check, test,
build, test:e2e (run as `ob lease run cpu:browser -- bun run test:e2e`), plus `bunx wrangler deploy --dry-run --outdir /tmp/<name>-dry` for a web app), and
`git status` is clean.

## 3. Show the dry run

Show the human the tree, the scripts, the gate output and the exact commands for steps 4 and 5.
Nothing so far has touched GitHub or Cloudflare.

Done when: the human has seen it.

## 4. Create the private GitHub repo, only on an explicit yes

This publishes to an external service, so it waits for the human to confirm the name.

**Pick the GitHub repository owner first: your GitHub account or organisation.** A new product of a suite you keep in
its own organisation is created in that organisation. Every other new project is created under your
own account. Existing repos stay where they are until a move is planned. Set it once:

```bash
OWNER=<your-organisation>   # a new product of the suite
OWNER=<your-account>        # anything else
gh repo create "$OWNER/<name>" --private --source . --remote origin --push
```

Always `--private`. If they decline, document local squash onto `main` after the gate in the repo's `AGENTS.md`, commit that, record the Architect's responsibility in private rules and keep the repo local-only. Step 5 still works
without `--remote`.

Done when: `gh repo view "$OWNER/<name>" --json visibility` reads `PRIVATE`, or the human declined and the landing rule is committed.

## 5. Register with ob

Register it in the team settled in step 1. Leave out `--remote` if the lead declined step 4. For a new team, first run `ob t3 team add <team> --icon <emoji> --display-name <Name>`.

```bash
ob project add <name> --kind <kind> --team <team> [--remote "git@github.com:$OWNER/<name>.git"]
```

Done when: `ob project list` shows the row, and `ob t3 team show <team>` lists the project.

## 6. Hand off

Load [repository setup](existing-repo.md) and follow it from step 2 (`AGENTS.md` exists). Its standard
check should file nothing for a repo built here. Run `ob t3 team home <team>` (it makes the home, or adds the project to the member list of a home that exists): `ob` looks for checkouts in `~/dev/<team>` only when the team's home is in it. The first deploy is its own ticket following the project's deployment rules. That ticket adds the D1 binding, applies the
migrations, seeds the smoke accounts and stores their credentials (see "Deploy order" in the
standard).

## Dry run, end to end

Steps 1 to 3 have been run for real (a web app, in a scratch directory,
twice; the second run followed step 2 word for word). The whole gate passed: typecheck, type-aware
lint, format:check, the tests (smoke isolation, payment guard), build, test:e2e and the wrangler
dry run. `test:smoke` also passed against a locally served build. Steps 4 and 5 were not run because
they call GitHub. The only external calls in steps 1 to 3 are the package installs.
