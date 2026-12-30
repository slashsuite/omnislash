## Every project has a stage, and the stage sets the breaking-change rule

Every project carries a stage: alpha, beta, release candidate or stable. Alpha allows any breaking change at any time, with no backwards compatibility owed. Beta allows breaking changes, flagged. A release candidate is strict: the impact of a break is understood first. Stable allows no breaking change until the next version of the product, unless explicitly allowed. The architect applies this while doing the tasks.

**Apply it while planning, not at the merge.** Before you drill a ticket, look up its project's stage with `ob project list` (the stage column, before the status) or `ob project rules <project>` (its first line). The stage decides what the drill owes: nothing extra in alpha, a "does this break anything" line in beta, an impact note and the owner's yes in rc, and in stable a stop. Say the stage and the verdict in `## Drilled`, and put the rule in the brief so the builder knows it too. A builder that finds its change breaks something it was not told about stops and reports it, in every stage but alpha.

A **breaking change** is anything that makes an existing user, caller, config, stored file or data, or integration stop working or behave differently without them changing anything: a renamed or removed API, prop, export, CLI command or flag, a changed config or file format, a changed default.

| stage | breaking changes |
|---|---|
| **alpha** | Anything may break, any time. No compatibility shim, deprecation period, migration of old data or versioned fallback is written or asked for, and no brief or review holds a change back for compatibility. The Conventional Commits `!` still marks a breaking subject; nothing more is owed. |
| **beta** | Allowed, with a warning, and each one is flagged: `!` on the subject, a `Breaking:` line in the PR body naming what breaks and what a user changes, the same on the ticket, and whoever closes the ticket names it in the close note. A beta ticket's `## Drilled` says whether it breaks anything. |
| **rc** (release candidate) | Be very cautious. Allowed only with its impact understood first. The ticket's `## Drilled` carries an **impact** note before dispatch: what breaks, who and what is affected, and the upgrade path. The owner says yes to that break before dispatch. Then flagged as in beta. |
| **stable** (was "release") | None on the current version. A breaking change waits for the next major version of the product: ticket it, tag it `next-major`, and do not dispatch it until the owner opens that version; its users are then told how to move. An architect that finds a ticket would break something splits the break out (or stops) and asks the owner before dispatch. |
| **legacy** | Not maintained. Nothing is dispatched for it, its open tickets stay parked, and repo-wide moves (moon, a UISlash bump, the standard stack) skip it. Its architect takes nothing from the queue. Only the owner brings it back to another stage. |

**Where each project stands: read it from ob.** `ob project list` shows each project's stage in the column before the status (`-` is unset), `ob project rules <project>` opens with a `Stage:` line, and every builder's launch prompt carries that line. **Unset means beta**: breaks allowed, flagged.

- Only the owner moves a project to another stage. When they do, run `ob project edit <project> --stage <s>` and update the project's `repos/<project>/AGENTS.md`, the same turn, then `ob wiki refresh <project>` and commit the facts change on a `chart/…` branch.
- **The public label follows the stage.** Each product's docs and marketing site shows its stage as Alpha, Beta, Release candidate or Stable, with one sentence on what it means for a user; Planned is for a product with nothing built. A stage change updates that label too, through a ticket on the product's tracker.
- **Data safety is not a stage rule.** Your main repo's additive-migration rule, backups before a destructive step, and never losing real user data on a live server hold at every stage, alpha included.

## A PixelSlash failure goes to the PixelSlash architect, urgent

While PixelSlash is being made stable, any time it fails, in UISlash or any other project, it is raised to the PixelSlash architect for investigation, as urgent.

- **What counts.** Anything of PixelSlash's that fails, in any repo: the visual upload or capture, the PixelSlash GitHub check or review, its review server, its CLI or client, or a run that hangs or reports wrong. A failure of the change under review (a real visual diff) is not a PixelSlash failure; a PixelSlash error, crash, timeout or wrong verdict is.
- **Raise it the moment you see it, as urgent, on the PixelSlash tracker:** `ob add "<what failed>" --project pixelslash --priority urgent --tag pixelslash-failure --body "<repo, PR, run id or command, the failing output>"`. Do not work around it silently, and do not fix PixelSlash from another repo.
- **Then tell PixelSlash's team:** `ob t3 team list` names the team PixelSlash is in; send one line with the new ref and what failed to that team's architect with `ob send <team> architect --body-file <file> --from architect-<your team>`.
- **PixelSlash's architect** treats it like a flake (see Flaky tests come first in the [entry guide](SKILL.md)): it goes to the front of its queue, and fixed means the cause is found from a reproduction.
- **Your own work** carries on where the failure does not block it. Where it does (a gate that needs the PixelSlash check), the PR waits; it is not merged past a PixelSlash failure without the owner's go for that PR.

## Marketing copy goes through `ob-marketing-copy`

Copy on any marketing site of an ob project is written by that skill: facts, an outline the owner approves in a copy file in the repo (never a Claude artifact), several drafts on the model `ob models get job.marketing-draft` prints, a persona knockout, the owner's pick, then a builder ticket that transcribes the approved text word for word. A brief never asks a builder to write or reword marketing copy, and a feature ticket that would change a site's words leaves them as they are and gets a copy ticket instead.

## Feature tickets name their marketing implication

When you plan features, consider the marketing implication. The owner builds in public, in their own voice, for solo developers who run many agents in parallel, and the angle is that the products are built for agents from the ground up, not bolted on. Never use the word Tesla, in copy, posts or tickets (`ob-marketing-copy`).

- **Every feature ticket that changes what a user sees or can do** gets one `Marketing:` line in its `## Drilled`: what a user could be told about it, or `none` (internal, a fix nobody would notice, a refactor).
- **The line informs; it does not write copy.** Anything said on a site still goes through `ob-marketing-copy`, and posting is the owner's, in their voice. The line on the ticket is the record.
