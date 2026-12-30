# Skills

Agent skills for running `ob`, in the [Claude Code skill format](https://docs.claude.com/en/docs/claude-code/skills): one folder per skill, each with a `SKILL.md` (frontmatter `name` and `description`, then the procedure) and any files it loads.

They tell an agent how to work with `ob`: how to read the live command surface, file a ticket and hand it to a builder, hand finished work back, ask the owner questions, run an unattended night or stop for one, review token usage, and a few general procedures (merge conflicts, local image reading, Slack triage, verifying a signed-in page).

## Use

The skills assume `ob` is on your `PATH`.

Link one skill into your personal skills folder:

```bash
mkdir -p ~/.claude/skills
ln -sfn "$PWD/skills/<name>" ~/.claude/skills/<name>
```

Or link every skill in this folder:

```bash
mkdir -p ~/.claude/skills
for s in skills/*/; do ln -sfn "$PWD/${s%/}" ~/.claude/skills/; done
```

Run either from the root of your OmniSlash checkout. A linked skill follows the checkout, so a `git pull` updates it.
After adding, renaming or removing a skill, run `ob skills doctor --fix` to install new links and retire stale links managed by this checkout.

## What is here

| Skill | What it does |
|---|---|
| `ob-cli` | Loads the live `ob` command index from `ob --help` |
| `ob-ask-one-by-one` | Puts every question to the owner through the question tool, one at a time |
| `ob-refine` | Files the session's durable facts and reusable procedures on demand |
| `ob-new-ticket-implement` | Turns a request into a ticket, a worktree and a spinoff thread |
| `ob-spinoff-handoff` | Hands a finished build to the team’s sentinel for review and merge |
| `ob-ux-hill-climb` | Scores a site's UI against rivals and re-scores until it wins every cell |
| `ob-going-to-bed` | Works the buildable queue unattended overnight, logging every call |
| `ob-good-night` | Stops every thread and locks work until 07:00 |
| `ob-muse` | Explores one thought with the owner in a fresh thread, tickets it once confirmed, then closes the thread |
| `ob-design-review` | Checks a design independently before owner approval and verifies the handover |
| `ob-brief-review` | Checks the drilled ticket blind before dispatch |
| `ob-acceptance-review` | Checks the finished change against the approved outcomes and verifies the reviewed revision through merge |
| `ob-visuals` | Draws flows, sequences, architecture, data charts and screen mock-ups on demand |
| `ob-usage-review` | Daily token review: at most three levers, each adopted or skipped |
| `ob-resolving-merge-conflicts` | Resolves an in-progress merge or rebase conflict |
| `ob-vision-understand` | Reads screenshots and images with a local vision model |
| `ob-slack-triage` | Finds unanswered Slack messages and drafts replies from `ob` state |
| `ob-verify-an-auth-gated-page-without-oauth` | Verifies a signed-in page locally when OAuth cannot be completed |
| `ob-spinoff` | The builder's procedure: build in a worktree, gate, commit, open a PR, hand off and stop |
| `ob-land` | Covers the builder’s PR and handoff, then the sentinel’s checks, merge, deployment verification and ticket closure |
| `ob-babysit-pr` | Tracks checks and review activity on an open PR, with `pr-wait` for manual use |
| `ob-skeptical-review` | Read-only reader legs that presume every changed line is wrong until shown right |
| `ob-leaving-pr-comments` | Leaves a GitHub comment on the owner's behalf, only after they confirm the exact text |
| `ob-ui-testing` | How UI tests are written, configured and run in every repo, with evals |
| `ob-sentinel` | Checks and merges builder PRs and verifies deployment |
| `ob-good-morning` | Morning catch-up: one digest across every architect, then each open item asked and routed back |
| `ob-morning-planning` | Writes the day report and retro a night without good night skipped, then runs good morning |
| `ob-marketing-copy` | Writes marketing site copy from agreed facts, through an approved outline, drafts and a persona knockout |
| `ob-new-project` | Scaffolds a new project on the standard stack, with the stack's standard and template |
| `ob-project-create` | Creates a Projects project and answers its Intake questions from the discussion |
| `ob-wire-ob-architect-into-a-repo` | Sets up another repo so the architect, its plugins and `ob agents` work in it |
| `ob-live-proof-local-tracker` | Runs a real end-to-end `ob` proof against a throwaway tracker, never the live one |
| `ob-take-a-site-to-production` | Takes a website live on its real domain, or audits one that is, ending on a go-live report |
| `ob-architect` | Plans and dispatches builds. Merges only its own chart and docs(skill) PRs and owner-approved spike report PRs |
| `add-tailwind-theme` | Adds a dark or other second theme to a Tailwind v4 app through role-named tokens |
| `ob-add-a-second-theme-to-a-tailwind-v4-app` | Deprecated alias; forwards to `add-tailwind-theme` |
| `ob-deploy-a-worker-on-a-subdomain-of-a-live-zone` | Deploys a Cloudflare Worker to a subdomain of a live zone, with credentials from `ob secret` |
| `ob-model-a-state-machine` | Models a lifecycle in TLA+ so TLC finds the shortest path that breaks each rule |
| `ob-unattended-job-exit-codes` | The exit-code contract for a cron job, timer or watcher |
| `ob-verify-a-project` | Writes and keeps honest a project's verify section and feature map |
| `ob-arena` | Opt-in: several candidates attempt one artifact, a judge scores them, the best takes the others' strongest parts |
| `ob-swarm` | Opt-in: parallel workers on slices of one job, or racing on one brief, ending in one report |

One skill that others refer to, `ob-infra`, is not in this folder: it holds your own hosts and addresses.

## Credits

`ob-babysit-pr` (and its `pr-wait` script) and `ob-leaving-pr-comments` are adapted from [t3dotgg/tstack](https://github.com/t3dotgg/tstack)'s `babysit-pr` and `leaving-pr-comments`. `ob-arena`, `ob-swarm` and `ob-verify-a-project` are adapted from Cursor's pstack.
