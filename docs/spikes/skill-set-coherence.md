# Choose a skill by the job it does

Keep 37 entry points. Rename 36 and keep one. Merge repeated instructions within the procedures. Cut no user action. The most dangerous ambiguity is at bedtime. **Lock work overnight** stops work across teams. **Run overnight queue** allows work to continue. Never infer either from a farewell. If intent is unclear, ask. An active lock wins.

For morning use, choose **Review open decisions** for answers alone or **Plan the day** for a cross-team plan including that review. Preserve standalone review and resume behavior. A plan must never prompt twice for focus or send a premature update.

## Catalog

Snapshot `origin/main` at `10f5396e63b7fc63c12af66ed6a714385d08f241`, 17 December 2026. Use `ob-<verb>-<object>` with optional qualifiers, lowercase and hyphenated. Start with the action, name its result or scope, and use technical terms only where the task requires them. Keep families in the index. Reserve role names for launch configuration. Each description below doubles as a plain-language purpose and selection trigger. Users are intended callers, not access controls. Preserve explicit invocation for roles and both parallel tools.

The last column lists other catalog names mentioned in each current SKILL.md, including referrals and contrasts, with the common `ob-` omitted. A mention alone need not execute anything. The next section covers shared duties even without a mention.

### Day and night

| Current | Action | Proposed | Users | Draft description | Related names |
|---|---|---|---|---|---|
| ob-good-night | Rename | ob-lock-work-overnight | owner | End the day by checkpointing work, pausing schedules, saving the report and arranging the wake. | going-to-bed, good-morning, morning-planning, usage-review |
| ob-going-to-bed | Rename | ob-run-overnight-queue | architect | When unattended work is authorized, advance ready tickets and log decisions for morning review. | architect, ask-one-by-one, good-morning |
| ob-good-morning | Rename | ob-review-open-decisions | owner | For a standalone catch-up, collect unresolved decisions across teams, ask one at a time and route answers. | architect, ask-one-by-one, going-to-bed, good-night, morning-planning, spinoff-handoff |
| ob-morning-planning | Rename | ob-plan-the-day | owner | At daily planning, recover missing reports, review decisions and publish one plan across teams. | good-morning, good-night |
| ob-usage-review | Rename | ob-review-token-spend | owner | When reviewing daily costs, compare usage and decide on up to three savings. | architect, ask-one-by-one |

### Roles and intake

| Current | Action | Proposed | Users | Draft description | Related names |
|---|---|---|---|---|---|
| ob-architect | Rename | ob-plan-team-work | architect | On team planning launch, clarify requests, prioritize tickets and dispatch work. | arena, ask-one-by-one, babysit-pr, going-to-bed, good-morning, good-night, land, marketing-copy, morning-planning, muse, new-project, resolving-merge-conflicts, sentinel, skeptical-review, spinoff, spinoff-handoff, swarm, usage-review |
| ob-sentinel | Rename | ob-gate-team-prs | sentinel | On team handoff, check risk and CI, return unsafe changes and oversee merge and deployment. | architect, land, muse |
| ob-muse | Rename | ob-explore-an-idea | muse | When the owner wants to explore one thought, discuss it and file work only after confirmation. | architect, ask-one-by-one, sentinel |
| ob-new-ticket-implement | Rename | ob-start-ticket-work | owner | For an explicit implementation request, create the ticket and launch work in its own checkout. | architect, spinoff |

### Delivery and review

| Current | Action | Proposed | Users | Draft description | Related names |
|---|---|---|---|---|---|
| ob-spinoff | Rename | ob-run-assigned-ticket | builder | On assignment, select build, investigation or demo from ticket tags and follow its stopping rule. | architect, ask-one-by-one, babysit-pr, land, marketing-copy, skeptical-review, spinoff-handoff, ui-testing |
| ob-spinoff-handoff | Rename | ob-approve-ticket-handoff | owner | After human approval of an interactive build, submit it for review without merging. | babysit-pr, land, spinoff |
| ob-land | Rename | ob-land-a-pr | builder, sentinel, architect | When publishing or landing a change, check the target and follow the caller’s steps through PR creation or merge and release. | architect, babysit-pr, resolving-merge-conflicts, spinoff, spinoff-handoff |
| ob-babysit-pr | Rename | ob-monitor-pr-checks | sentinel, architect, builder | When waiting on a PR, track checks on its head and route failures to the responsible role. | land, leaving-pr-comments, spinoff |
| ob-skeptical-review | Rename | ob-review-changes-and-claims | builder, any agent | Before handoff, challenge a diff or verify report claims against evidence and resolve findings. | architect, new-project, spinoff |
| ob-leaving-pr-comments | Rename | ob-post-pr-comment | owner | When commenting for the owner, show the exact text and post only after confirmation. | — |
| ob-resolving-merge-conflicts | Rename | ob-resolve-merge-conflicts | any agent | During a conflicted merge or rebase, reconcile both changes and verify the result. | — |

### Team tools

| Current | Action | Proposed | Users | Draft description | Related names |
|---|---|---|---|---|---|
| ob-cli | Rename | ob-look-up-commands | any agent | When command syntax is uncertain, load the installed CLI help and inspect the relevant subcommand. | spinoff |
| ob-ask-one-by-one | Rename | ob-ask-one-question-at-a-time | any agent | When owner input is needed, ask one question per tool call and wait for its answer. | going-to-bed |
| ob-caveman | Rename | ob-shorten-status-updates | any agent | When concise output is selected, shorten working updates while preserving exact commands and formal text. | — |
| ob-refine | Rename | ob-save-session-lessons | owner | On request, save durable session facts and propose reusable procedures as tickets. | — |
| ob-slack-triage | Rename | ob-triage-slack | owner | When catching up on Slack, find unanswered messages and draft replies using current work records. | — |
| ob-vision-understand | Rename | ob-read-images-locally | any agent | When image contents need interpretation, use local vision to describe screenshots or pictures. | — |
| ob-swarm | Rename | ob-run-parallel-tasks | architect, any agent | Only with owner opt-in, divide work or race attempts under a declared rule and report evidence and gaps. | architect |
| ob-arena | Rename | ob-compare-drafts | architect, any agent | Only with owner opt-in, judge competing versions of one artifact and combine the strongest parts. | architect, marketing-copy, swarm |

### Project setup and release

| Current | Action | Proposed | Users | Draft description | Related names |
|---|---|---|---|---|---|
| ob-new-project | Rename | ob-scaffold-project | owner, architect | For a new project, scaffold the standard stack, show a dry run and obtain consent before remote creation. | land, wire-ob-architect-into-a-repo |
| ob-wire-ob-architect-into-a-repo | Rename | ob-configure-team-repo | architect | When onboarding a repository, install team instructions and verify role and plugin integration. | architect, cli, land, muse, new-project, skeptical-review, spinoff |
| ob-verify-a-project | Rename | ob-document-project-verification | architect, builder | When adding or changing features, maintain runnable verification instructions and the feature map. | — |
| ob-take-a-site-to-production | Rename | ob-launch-or-audit-site | architect, builder | Before launch or during a live audit, check the real domain and record release readiness. | ask-one-by-one, deploy-a-worker-on-a-subdomain-of-a-live-zone, ui-testing, infra |
| ob-deploy-a-worker-on-a-subdomain-of-a-live-zone | Rename | ob-deploy-worker-subdomain | builder | When adding a Cloudflare Worker to an existing zone, deploy on the chosen subdomain and verify routing. | infra |
| ob-unattended-job-exit-codes | Rename | ob-define-job-exit-codes | builder | When writing scheduled jobs or watchers, define exit statuses so automation distinguishes outcomes. | infra |

### Design and verification

| Current | Action | Proposed | Users | Draft description | Related names |
|---|---|---|---|---|---|
| ob-marketing-copy | Rename | ob-write-marketing-copy | architect, muse | When site wording changes, agree facts and outline, compare drafts and get final text approved. | architect, ask-one-by-one, land, spinoff |
| ob-ux-hill-climb | Rename | ob-benchmark-site-usability | architect, builder | When comparing a site with competitors, score each metric, improve weak spots and repeat the comparison. | architect, skeptical-review |
| ob-add-a-second-theme-to-a-tailwind-v4-app | Rename | ob-add-tailwind-theme | builder | When adding a second Tailwind v4 theme, use shared semantic tokens and verify both themes. | — |
| ob-ui-testing | Rename | ob-test-user-interfaces | builder | When adding or changing browser tests, configure and run them against user-visible behavior. | new-project, spinoff, verify-an-auth-gated-page-without-oauth |
| ob-live-proof-local-tracker | Rename | ob-test-with-local-tracker | builder | When proving tracker behavior end to end, use an isolated disposable tracker. | — |
| ob-verify-an-auth-gated-page-without-oauth | Rename | ob-test-signed-in-page-locally | builder | When OAuth is unavailable, verify the signed-in page with local test state. | — |
| ob-model-a-state-machine | Keep | ob-model-a-state-machine | builder, any agent | When checking lifecycle rules, model transitions in TLA+ and use TLC to find short counterexamples. | — |

## Where each shared instruction belongs

Locations below are `skills/ob-<name>/SKILL.md:line` at the snapshot. Keep short calls and local inputs at the other locations.

| Current locations | Shared duty | Single home and boundary |
|---|---|---|
| good-morning:16–30 and morning-planning:18–26,45–47 | Create today's focus and decide when to send it | Review open decisions owns focus creation and the digest. Plan the day passes the planning thread and defers sending until the plan is complete. It alone owns resumption. |
| good-night:33–38 and morning-planning:28–43 | Compile and store a dated report and retrospective | Keep one report procedure under lock-work-overnight, callable with a date independently of locking. Planning finds gaps and supplies historical inputs. |
| going-to-bed:30–42 and good-morning:57–78,89–99 | Ticket unresolved items and present them to the owner | Overnight work records each item once with its ticket. Review open decisions reconciles existing tickets, files only missing items and owns questions. |
| good-night:42–54 and architect:174–176 | Enforce the lock | Lock work overnight defines exceptions and wake behavior. Team planning checks the lock before work. |
| good-night:36 and usage-review:3–8 | Summarize token costs | Review token spend defines the figures. Day reports reuse a read-only summary without the interactive savings discussion. |
| ask-one-by-one:24–41 and muse:23, good-morning:89–91 | Ask one question per turn of the tool | Ask one question at a time owns mechanics. Callers own subject and destination. |
| architect:52–58 and sentinel:25–31 | Check the active role thread and forward stale requests | One shared role-start instruction under plan-team-work, parameterized by role. Both launchers load only that section before acting. |
| architect:485 and new-ticket-implement:67–100 | Launch a scored ticket | Start ticket work owns dispatch syntax, including an existing-ticket path. Plan team work owns prioritization and scoring. |
| spinoff:118,185–191 and land:95–105,153–173 | Check the target, publish and wait before transfer | Land a PR owns the sequence. Run assigned ticket owns readiness and its distinct investigation and demo exits. Keep human consent in approve-ticket-handoff (spinoff-handoff:4–8). |
| sentinel:38–63 and land:44,95–105,186,269 | Check mergeability, handle outages and release | Land a PR owns mechanics. Gate team PRs owns risk decisions and who may proceed. |
| babysit-pr:30–61,66–81 and land:173,227–228 | Interpret checks and wait on a head | Monitor PR checks owns waiting and wake routing. Land a PR decides when a pass is required. |
| spinoff:225–233 and skeptical-review:62–85,110–114 | Select readers and handle unavailable legs | Review changes and claims owns reader rules. The ticket procedure requests review and records its result. |
| swarm:13–34 and arena:13–38 | Budget parallel attempts and pick among results | Run parallel tasks owns cost, dispatch and race rules. Compare drafts calls it and alone owns independent judging and combining artifacts. Preserve simple races. |
| new-project:58–59,105–107 and wire-ob-architect-into-a-repo:57–86 | Write repo instructions | Configure team repo owns the template. Scaffold project renders it once and resumes setup at step two. |
| take-a-site-to-production:118,259 and deploy-a-worker-on-a-subdomain-of-a-live-zone:25–49,70–91 | Inspect DNS and verify deployment | Deploy worker subdomain owns those checks. Launch or audit site owns broader readiness and any apex-specific decisions. |
| marketing-copy:70–88 and spinoff:55–59 | Preserve approved wording | Write marketing copy owns approval and transcription rules. Ticket work checks for supplied final text. |

## What breaks and how to migrate

Apply the following to **each** catalog row. The ledger below locates its specific callers. A zero outside the directory still leaves manual commands and provider links at risk.

1. Ship the new directory, matching frontmatter, description, provider metadata and index together. Replace internal references including scripts, examples, templates and tests. Keep the old directory as an explicit-only forwarding skill with its original name, exact argument forwarding and no second procedure. Preserve existing aliases such as `/ob-spinoff-done`. A slash redirect cannot fix a filesystem read. Move tests that inspect headings to the canonical file, keep forwarding executables for paths such as `scripts/pr-wait` and `review-leg.ts`, and test old and new commands on each provider. For the unchanged name, edit only its description and index.
2. Test discovery and cleanup before rollout. In `apps/cli/src/commands/skills.ts:278–313`, Codex and Antigravity discovery filters on `ob-`, checks SKILL.md, links individual folders and retires stale owned links. Codex checks explicit-only policy in `agents/openai.yaml`. Give every stub both disable-model-invocation and a matching policy with allow_implicit_invocation set to false. Create the metadata where absent or one missing policy can stop linking. For Claude, explicitly install new per-skill links and later remove only owned stale links. The repair function at lines 157–166 only repoints existing differing links when the checkout copy is newer. Reconcile managed links after installing both names and again after retirement. Leave unrelated links and local folders alone.
3. If the CLI becomes Jasper, keep these suffixes. If skills follow the brand, first teach both discovery and cleanup to recognize both prefixes, test mixed installations and update generated commands. Publish `jasper-` names directly with old `ob-` stubs pointing to the final destination. Avoid redirect chains. A binary rename alone need not change skill names.
4. Treat role seeds separately. `apps/cli/src/commands/role.ts:154` and `apps/cli/src/role-brief.ts:336` interpolate role IDs. Replace both with one role-to-command map, retain role IDs and test all three roles. `platform/cli-coord/test/spike-guidance.test.ts:3,14–63` constructs skill paths from suffixes too. Update its six distinct inputs. For other repos, update the wiring template, command files, launcher, agent instructions and project rules, then refresh installed copies and test a fresh launch (wire-ob-architect-into-a-repo:49,107–113,170). Keep the old architect entry until consumers confirm migration. No external checkout audit.
5. Keep `ob-infra` private and unchanged (skills/README.md:69). Worker deploy:14, site launch:24 and unattended jobs:26 refer to it. Preserve that lookup even under Jasper. The ledger includes test labels and docs mentioning it. Do not create a public stub that shadows local data.

### Live checks

On 17 December, `ob schedule list --all --json` returned 43 jobs. Scanning prompt and command fields found these names. Counts here are job counts. Keep private text out of the repo.

| Name | Enabled | Paused |
|---|---|---|
| ob-architect | 2 (12, 13) | 2 (7, 19) |
| ob-going-to-bed | 0 | 2 (18, 19) |
| ob-land | 0 | 2 (17, 47) |

Redacted scan and output, with one row per matching job and repeated names retained.

```sh
ob schedule list --all --json | python -c '
import json, re, sys
jobs = json.load(sys.stdin)
print(len(jobs))
for job in sorted(jobs, key=lambda j: j["id"]):
    hits = re.findall("ob-[a-z-]+", (job["prompt"] or "") + " " + (job["command"] or ""))
    if hits:
        print(job["id"], int(job["enabled"]), *hits)'
```

```text
43
7 0 ob-architect
12 1 ob-architect ob-architect
13 1 ob-architect ob-architect
17 0 ob-land
18 0 ob-going-to-bed
19 0 ob-going-to-bed ob-architect
47 0 ob-land
```

Update both occurrences in each enabled prompt and all paused references before reactivation. Preserve pause state. Job 19 needs both replacements. Recheck the JSON before removing any stub.

Ran `ob role brief <team> <role> --peek` for architect, sentinel and muse on all four teams named by schedules. All twelve included their matching skill. One architect brief also mentioned ob-good-night, ob-land, ob-sentinel and ob-spinoff. Recheck generated and carried-over text separately. For each non-null team in the schedule output and each role, filtered with `grep -oE 'ob-[a-z-]+' | sort -u | xargs`. The rows below replace private team names with letters and retain the distinct names per brief.

| Team | Architect | Sentinel | Muse |
|---|---|---|---|
| A | ob-architect ob-good-night ob-land ob-sentinel ob-spinoff | ob-sentinel | ob-muse |
| B | ob-architect | ob-sentinel | ob-muse |
| C | ob-architect | ob-sentinel | ob-muse |
| D | ob-architect | ob-sentinel | ob-muse |

Other teams, manual shortcuts and historical prompts remain unknown. No live settings changed.

## Follow-up order

Each numbered step is one change unless it specifies a repeated ticket. Use one ticket per named skill for repeated changes, in listed order. Each rename includes its ledger consumers, index, forwarding path and regression tests. Recheck the ledger against current main before starting. Every edit that moves instructions should check and refresh line numbers as well as paths in `platform/state-machine/src/role.ts:162–200` and `docs/role-state-machine.json` (for example line 49), even if the name stays the same.

1. Add catalog consistency tests for folder, frontmatter and explicit invocation, including a failing case for a stub missing its Codex policy. Refresh the state-machine description.
2. Prove forwarding and provider discovery with the theme skill. Include mixed-prefix tests before using Jasper.
3. Repeat for image reading, signed-in page testing, local tracker testing, job exits, merge conflicts, Slack triage and PR comments.
4. Repeat for session lessons, CLI lookup, owner questions, status style, UI testing and project verification. Check generated prompts and style settings separately from skill names.
5. Repeat for Worker deployment, site launch, repo setup and scaffolding, moving each shared procedure to its home first.
6. Repeat for marketing copy, usability comparison, parallel tasks and draft comparison. Test that neither parallel tool starts implicitly.
7. Repeat for token review, decision review, day planning, overnight queue and work lock. Test standalone review, interrupted planning, missed reports and lock precedence. Migrate queued prompts with their corresponding changes.
8. Repeat for PR monitoring, claims review, PR landing, owner handoff, ticket intake and assigned work. Exercise old script paths and separate build, investigation and demo endings.
9. Introduce the role map with unchanged outputs. Then migrate idea exploration, PR gating and team planning in separate tickets, checking generated briefs, installed repo commands and schedules each time.
10. Retire each family's stubs separately only after a fresh scan, provider checks and confirmation from external consumers. Keep unresolved aliases.

## Reference ledger

For each heading substitute the literal name for `$name` and run

```sh
git grep -n -F -e "$name" origin/main -- . ':(exclude)skills/**'
```

Counts are matching lines, once per line per search. Paths below omit the revision. Ranges include every intervening line. Fixed strings deliberately include longer names, incidental matches and historical text. Inspect those before editing. Source hits can emit obsolete instructions, tests can assert old paths or prompts, and docs can keep teaching stale commands. Generated names need the separate checks above.

### ob-add-a-second-theme-to-a-tailwind-v4-app (0 lines)

No literal matches.

### ob-architect (53 lines)

- `FACTS.md` 38
- `FEATURES.md` 161, 189
- `GLOSSARY.md` 153
- `README.md` 47
- `apps/cli/docs/commands.md` 414, 440, 568, 572
- `apps/cli/docs/guide.md` 1435, 1589
- `apps/cli/opencode/architect-tui.sh` 6, 50
- `apps/cli/opencode/templates/agents/architect.md` 10
- `apps/cli/opencode/templates/commands/ob-architect.md` 6
- `apps/cli/src/repo-private.ts` 124
- `apps/cli/src/settings.ts` 50–51
- `apps/cli/src/stage.ts` 2
- `apps/cli/src/t3/dispatch.ts` 442
- `apps/cli/src/t3/surface-probe.ts` 486
- `apps/cli/test/fixtures/t3/grouping.json` 99
- `docs/project-facts/README.md` 31
- `docs/role-state-machine.json` 49–51, 53–55, 59, 75, 78
- `platform/cli-coord/src/commands/spinoff.ts` 1517
- `platform/cli-coord/src/spinoff-check.ts` 408, 421, 434
- `platform/cli-coord/test/project-wire-os217.test.ts` 30, 70
- `platform/cli-coord/test/spinoff-spike-1826.test.ts` 137
- `platform/cli-coord/test/spinoff.test.ts` 764
- `platform/cli-core/test/role-brief.test.ts` 210, 466
- `platform/cli-core/test/team-2255.test.ts` 237
- `platform/state-machine/src/role.ts` 166–168, 170–172, 176, 192, 195
- `platform/state-machine/test/role.test.ts` 57

### ob-arena (0 lines)

No literal matches.

### ob-ask-one-by-one (1 lines)

- `FEATURES.md` 162

### ob-babysit-pr (12 lines)

- `FACTS.md` 24, 32
- `FEATURES.md` 163
- `apps/cli/docs/commands.md` 419
- `platform/cli-coord/src/commands/handoff-ci.ts` 19, 248, 258
- `platform/cli-coord/test/handoff-ci-2044.test.ts` 107, 122
- `platform/cli-core/test/pr-wait-phase-os285.test.ts` 9
- `platform/cli-core/test/pr-wait-pixelslash-2544.test.ts` 1, 8

### ob-caveman (8 lines)

- `FACTS.md` 12
- `apps/cli/docs/commands.md` 423
- `platform/cli-coord/src/spinoff-style.ts` 22
- `platform/cli-coord/test/spinoff-style.test.ts` 92, 574, 583–585

### ob-cli (15 lines)

- `FACTS.md` 89
- `FEATURES.md` 164
- `apps/cli/command-plugins/whatsapp/plugin.ts` 11
- `apps/cli/docs/guide.md` 1896, 1898
- `apps/cli/src/api/client-handlers.ts` 103
- `apps/cli/src/cli.ts` 16
- `apps/cli/test/pg/cluster.ts` 68, 73, 97
- `apps/cli/test/preload.ts` 54
- `apps/cli/test/scratch-root.ts` 20
- `platform/cli-core/test/remote-client.test.ts` 72
- `platform/cli-core/test/replica-meta-1931.test.ts` 58
- `platform/cli-db/test/db-capture-337.test.ts` 18

### ob-deploy-a-worker-on-a-subdomain-of-a-live-zone (0 lines)

No literal matches.

### ob-going-to-bed (1 lines)

- `FEATURES.md` 165

### ob-good-morning (1 lines)

- `FEATURES.md` 166

### ob-good-night (18 lines)

- `FACTS.md` 53, 90
- `FEATURES.md` 167
- `apps/cli/docs/commands.md` 484, 851
- `apps/cli/src/commands/night.ts` 71
- `apps/cli/src/night.ts` 1, 4
- `apps/cli/src/role-deliver.ts` 165, 167, 171
- `apps/cli/src/t3/night.ts` 21, 109
- `apps/cli/test/t3-night.test.ts` 103
- `platform/cli-core/test/night-lock.test.ts` 2
- `platform/cli-core/test/role-end.test.ts` 960
- `platform/cli-core/test/role-tick.test.ts` 80
- `platform/cli-core/test/scheduled-jobs-os311.test.ts` 75

### ob-land (26 lines)

- `.githooks/pre-push` 2, 7, 11, 35
- `FACTS.md` 32
- `FEATURES.md` 168
- `apps/cli/docs/commands.md` 419, 429, 550
- `apps/cli/src/t3/dispatch.ts` 1934, 2062, 2099, 2164, 2443
- `docs/role-state-machine.json` 83
- `platform/cli-coord/src/commands/spinoff.ts` 3035, 4482, 5293
- `platform/cli-coord/src/land-guard.ts` 16
- `platform/cli-coord/src/spinoff-conflicts.ts` 411
- `platform/cli-coord/test/spike-guidance.test.ts` 56
- `platform/cli-coord/test/spinoff-gateable-454.test.ts` 107
- `platform/cli-coord/test/t3-ready-note-1205.test.ts` 8
- `platform/cli-coord/test/t3-readying-note-1133.test.ts` 146
- `platform/cli-core/test/api-spinoff-360.test.ts` 1930
- `platform/state-machine/src/role.ts` 200

### ob-leaving-pr-comments (1 lines)

- `FEATURES.md` 169

### ob-live-proof-local-tracker (1 lines)

- `FEATURES.md` 170

### ob-marketing-copy (1 lines)

- `FEATURES.md` 171

### ob-model-a-state-machine (0 lines)

No literal matches.

### ob-morning-planning (2 lines)

- `FEATURES.md` 172
- `apps/cli/test/skills-doctor-os182.test.ts` 255

### ob-muse (14 lines)

- `FACTS.md` 38
- `FEATURES.md` 173
- `apps/cli/docs/guide.md` 1434–1435
- `apps/ob-dashboard/src/lib/machine.ts` 103
- `docs/role-state-machine.json` 45–48
- `platform/cli-core/test/team-2255.test.ts` 277
- `platform/state-machine/src/role.ts` 162–165

### ob-new-project (10 lines)

- `.gitignore` 29
- `.moon/workspace.yml` 44
- `FEATURES.md` 174
- `knip.json` 58–62
- `scripts/ts-coverage.test.ts` 11
- `tsconfig.base.json` 3

### ob-new-ticket-implement (1 lines)

- `FEATURES.md` 175

### ob-refine (2 lines)

- `FEATURES.md` 176
- `platform/cli-coord/test/spinoff-reconcile-1201.test.ts` 98

### ob-resolving-merge-conflicts (2 lines)

- `FEATURES.md` 177
- `platform/cli-coord/src/spinoff-conflicts.ts` 411

### ob-sentinel (10 lines)

- `FACTS.md` 38
- `FEATURES.md` 178
- `apps/cli/docs/guide.md` 1435
- `docs/role-state-machine.json` 82
- `platform/cli-coord/test/inbox-handoff.test.ts` 131
- `platform/cli-coord/test/team-handoff-2255.test.ts` 174, 243
- `platform/cli-core/test/role-brief.test.ts` 139
- `platform/cli-core/test/role-run.test.ts` 362
- `platform/state-machine/src/role.ts` 199

### ob-skeptical-review (26 lines)

- `FACTS.md` 32, 35
- `FEATURES.md` 179
- `apps/cli/docs/commands.md` 561–562, 770, 772
- `apps/cli/src/commands/review.ts` 29
- `apps/cli/src/review-legs.ts` 3
- `apps/cli/src/review-run.ts` 16, 40
- `apps/cli/test/review-run-os210.test.ts` 20, 23
- `docs/role-state-machine.json` 69
- `platform/cli-coord/src/spinoff-spike.ts` 195
- `platform/cli-coord/test/t3-readying-note-1133.test.ts` 178–179
- `platform/cli-core/test/model-alias-guard.test.ts` 20
- `platform/cli-core/test/model-routes-os145.test.ts` 202
- `platform/cli-core/test/review-leg-antigravity-os130.test.ts` 21, 24
- `platform/cli-core/test/review-leg-failed-line-os182.test.ts` 7, 11
- `platform/cli-core/test/review-ranges-os175.test.ts` 2
- `platform/cli-core/test/review-readers-read-os238.test.ts` 2
- `platform/state-machine/src/role.ts` 186

### ob-slack-triage (8 lines)

- `FEATURES.md` 180
- `apps/cli/CHANGELOG.md` 90
- `apps/cli/docs/commands.md` 198
- `apps/cli/docs/guide.md` 67, 91
- `apps/cli/src/commands/brief.ts` 16
- `apps/cli/src/commands/slack.ts` 12
- `apps/cli/src/db/servable.ts` 197

### ob-spinoff (51 lines)

- `FEATURES.md` 56, 181–182
- `apps/cli/docs/commands.md` 414, 418–419
- `apps/cli/docs/guide.md` 1027, 1081
- `apps/cli/src/commands/review.ts` 29
- `apps/cli/src/t3/dispatch.ts` 213
- `docs/role-state-machine.json` 68, 70, 73–74, 76–77
- `platform/cli-coord/src/commands/handoff-ci.ts` 242
- `platform/cli-coord/src/commands/spinoff.ts` 4388, 7322, 7344, 7359
- `platform/cli-coord/src/spinoff-flake.ts` 45
- `platform/cli-coord/test/spinoff-flake-slot-2230.test.ts` 38
- `platform/cli-coord/test/spinoff-ready-1188.test.ts` 234
- `platform/cli-coord/test/spinoff.test.ts` 206, 213–214, 224, 252, 255, 264, 266, 274, 319, 338, 379, 440, 480, 536
- `platform/cli-coord/test/t3-dispatch.test.ts` 319
- `platform/cli-core/test/api-spinoff-360.test.ts` 363, 520, 815
- `platform/cli-core/test/mac-flake-box.test.ts` 10
- `platform/cli-core/test/review-ranges-os175.test.ts` 2
- `platform/state-machine/src/role.ts` 185, 187, 190–191, 193–194

### ob-spinoff-handoff (9 lines)

- `FEATURES.md` 182
- `apps/cli/docs/commands.md` 414, 418–419
- `apps/cli/docs/guide.md` 1027, 1081
- `docs/role-state-machine.json` 74
- `platform/cli-coord/src/commands/spinoff.ts` 4388
- `platform/state-machine/src/role.ts` 191

### ob-swarm (0 lines)

No literal matches.

### ob-take-a-site-to-production (1 lines)

- `FEATURES.md` 183

### ob-ui-testing (2 lines)

- `FEATURES.md` 184
- `apps/ob-dashboard/src/routes/__root.tsx` 31

### ob-unattended-job-exit-codes (0 lines)

No literal matches.

### ob-usage-review (2 lines)

- `FEATURES.md` 185
- `apps/cli/docs/commands.md` 564

### ob-ux-hill-climb (1 lines)

- `FEATURES.md` 186

### ob-verify-a-project (0 lines)

No literal matches.

### ob-verify-an-auth-gated-page-without-oauth (1 lines)

- `FEATURES.md` 187

### ob-vision-understand (1 lines)

- `FEATURES.md` 188

### ob-wire-ob-architect-into-a-repo (2 lines)

- `FEATURES.md` 189
- `README.md` 47

### ob-infra (3 lines)

- `apps/cli/docs/commands.md` 565
- `platform/cli-core/test/api-gmail-draft-1757.test.ts` 64, 295
