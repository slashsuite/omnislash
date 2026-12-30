# Jasper skills

[Six personas](ob-cli/team.md) work together. Jasper carries the current record along every arrow. The Reviewer comes back with fresh eyes at each checkpoint. You make the decisions that require approval.

```mermaid
flowchart TD
  J[Jasper · carries the record at each step] --> M[Muse]
  M --> D[Reviewer · design]
  D -->|gaps| M
  D -->|ready for your decision| L[You]
  L -->|approved design| A[Architect]
  A --> R[Reviewer · readiness]
  R -->|gaps| A
  R -->|checked brief| B[Builder]
  B --> C[Reviewer · acceptance]
  C -->|findings| B
  C -->|reviewed revision| H{Builder handoff}
  H -->|landable| S[Sentinel]
  H -->|needs your approval| Y[You]
  Y -->|approved| S
  S -->|send back| B
  S -->|verified| V[Delivered]
```

This shows a regular design-led build. Direct implementation requests start with the [Architect](ob-architect/new-ticket.md). See [team rules](ob-cli/team.md) for exceptions. For existing repositories use [repository setup](ob-new-project/existing-repo.md).

## Use

Install [Jasper](../ops/client/README.md) with both command names on your `PATH`. Open linked procedures relative to the real skill folder, including when using a symlink.

Link one skill into your personal skills folder:

```bash
mkdir -p ~/.claude/skills
ln -sfn "$PWD/skills/<name>" ~/.claude/skills/<name>
```

Or link every skill in this folder:

```bash
mkdir -p ~/.claude/skills
for s in skills/*/; do [ -f "${s}SKILL.md" ] && ln -sfn "$PWD/${s%/}" ~/.claude/skills/; done
```

Run either from the root of your OmniSlash checkout. A linked skill follows the checkout, so a `git pull` updates it.
After adding, renaming or removing a skill, run `ob skills doctor --fix` to install new links and retire stale links managed by this checkout.

## What is here

The Reviewer persona uses the four review skills below. Jasper runs through `jasper` or `ob`. Keep existing skill names when invoking them.

| Skill | What it does |
|---|---|
| `ob-cli` | **Personas** · Jasper carries records, decisions and evidence between stages. Includes isolated tracker proofs. |
| `ob-muse` | **Personas** · Explore an idea with you and pass on the approved design |
| `ob-architect` | **Personas** · Plan, review readiness and dispatch, including new requests and child tickets |
| `ob-spinoff` | **Personas** · Builder implementation, testing, unattended job contracts and handoff |
| `ob-sentinel` | **Personas** · Verify the reviewed revision and delivery, merge ordinary work and close it |
| `ob-design-review` | **Reviewer checkpoints** · Checks a design independently before your approval and verifies the handover |
| `ob-brief-review` | **Reviewer checkpoints** · Checks the drilled ticket blind before dispatch |
| `ob-acceptance-review` | **Reviewer checkpoints** · Checks the finished change against the approved outcomes and verifies the reviewed revision through merge |
| `ob-skeptical-review` | **Reviewer checkpoints** · Read-only reader legs that presume every changed line is wrong until shown right |
| `ob-morning-planning` | **Lead workflows** · Plan the day, including catch-up, unanswered questions and usage review |
| `ob-good-morning` | **Lead workflows** · Morning catch-up: one digest across every architect, then each open item asked and routed back |
| `ob-good-night` | **Lead workflows** · Stops every thread and locks work until 07:00 |
| `ob-going-to-bed` | **Lead workflows** · Works the buildable queue unattended overnight, logging every call |
| `ob-usage-review` | **Lead workflows** · Review token use and record proposed or applied changes |
| `ob-refine` | **Lead workflows** · Files the session's durable facts and reusable procedures on demand |
| `ob-new-project` | **Lead workflows** · Scaffold a project or connect an existing repository to its team |
| `ob-project-create` | **Lead workflows** · Creates a Projects project and answers its Intake questions from the discussion |
| `ob-spinoff-handoff` | **Lead workflows** · Approve a needs-human build or request manual handoff |
| `ob-ask-one-by-one` | **Shared capabilities** · Puts every question to the lead through the question tool, one at a time |
| `ob-visuals` | **Shared capabilities** · Draws flows, sequences, architecture, data charts and screen mock-ups on demand |
| `ob-babysit-pr` | **Shared capabilities** · Tracks checks and review activity on an open PR, with `pr-wait` for manual use |
| `ob-land` | **Shared capabilities** · Verify and land changes, including conflict resolution |
| `ob-leaving-pr-comments` | **Shared capabilities** · Leaves a GitHub comment on the lead's behalf, only after they confirm the exact text |
| `ob-ui-testing` | **Shared capabilities** · How UI tests are written, configured and run in every repo, with evals |
| `ob-ux-hill-climb` | **Shared capabilities** · Scores a site's UI against rivals and re-scores until it wins every cell |

One skill that others refer to, `ob-infra`, is not in this folder: it holds your own hosts and addresses.

## Credits

`ob-babysit-pr` (and its `pr-wait` script) and `ob-leaving-pr-comments` are adapted from [t3dotgg/tstack](https://github.com/t3dotgg/tstack)'s `babysit-pr` and `leaving-pr-comments`.
