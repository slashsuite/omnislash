# Project documentation facts

Start at [the root facts](../../FACTS.md). Its final links stay fixed. The CLI owns
[cli.md](cli.md) and the dashboard owns [ob-dashboard.md](ob-dashboard.md).
Each has one hidden source path and SHA-256 followed by one single-line fact keyed
by the app directory plus `-documentation`. Keep the key even when the prose changes.

When an app README changes, read its diff and verify the sentence before copying
the new digest from `sha256sum apps/<project>/README.md`. A digest detects a changed
source but cannot judge the accuracy of the prose. Run `bun test scripts/project-facts.test.ts`
directly after Markdown edits (the task cache may omit Markdown inputs).
`bun scripts/project-facts.ts` prints the root followed by both entries in fixed order.
Leave that output untracked.

## Why start here

The 100 first-parent commits ending at `7d8f41d` touched 557 distinct paths.
Reproduce the full ranking with
`git log -100 --first-parent --format= --name-only 7d8f41d | sed '/^$/d' | sort | uniq -c | sort -rn`.

| Path | Commits touching it |
| --- | ---: |
| FACTS.md | 54 |
| apps/cli/docs/commands.md | 50 |
| apps/cli/src/help.ts | 41 |
| apps/cli/src/api/server.ts | 28 |
| apps/cli/docs/guide.md | 25 |
| apps/cli/src/api/handlers.ts | 21 |
| apps/cli/src/api/contract.ts | 21 |
| platform/cli-coord/src/commands/spinoff.ts | 20 |
| skills/ob-architect/SKILL.md | 17 |
| apps/cli/src/api/client-handlers.ts | 17 |

Separately, the 100 most recently updated project records sampled on 2026-12-16
(selected with `ob list --project omnislash --limit 100 --by updated`, then
read with `ob show` for each result) contained two mirrored conflict notes for one pair of revisions. Both named
`apps/cli/src/api/server.ts`, so that file has one verified event. Coverage for
other paths and unrecorded resolutions is unknown. The conflict recorder skips
conflicts confined to facts and lockfiles, so it cannot measure facts-only events. The samples cover different
populations. Facts led by edit frequency, while the server merits separate
investigation based on the recorded conflict.

In a temporary Git repository, two branches appended a line each at the end of
the root file from the same base. Git reported one content conflict. Two fresh
branches instead edited one sentence each in their own fragments. Git merged
cleanly, the diff contained only the two fragments and the composed view showed
both edits. This measures one controlled case. Long-term conflict rates are unknown.

## Migration and rollback

No existing entry moved. Keep product, runtime and licence changes in the root
under its existing review rule. Before moving another topic, define its owner,
source and unique key, add the link and validation test, and update contributor
guidance in the same change. To roll back, copy the two current sentences into
the root in place of the final links, then remove the pilot guidance, fragments,
composition script and its test together.
