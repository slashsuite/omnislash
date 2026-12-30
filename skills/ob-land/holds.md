**Before yielding with holds**, including during background checks, failed send-backs and pending decisions, the gating role must arrange its own renewal wake before the earlier lease expires. Allow for scheduler and inbox delay. A PR event or worker completion alone cannot guarantee renewal. Verify both renewals under the original holder on each wake. Never delegate the holder identity.

If timely renewal is uncertain, do not start work requiring exclusive access. Quiesce any such work and confirm it stopped before yielding. Record the pause, holder, checkout state, head and restart condition. Preserve required holds while valid and follow the stage’s release rules. On resume verify both holds, reacquire missing ones in order and recheck assignment, worktree, target and head before proceeding. Stop on contention or unexpected changes. Discard results that depended on lost exclusivity.

**Transfer for builds.** Prefer the builder or authorized relay completing the verified handoff first. If the builder still holds either lease, have them or the authorized relay hand off through [the normal procedure](../ob-spinoff-handoff/SKILL.md) and confirm both builder holds released before acquiring yours. Never wait for a live builder's leases while they wait for your stamp. Reserve the gating seat's own human-directed stamp below for a confirmed inactive builder with both builder holds absent and no work in flight.

**Gating seat:** before gating the PR head, merging or cleaning up, check which holds you already own, then acquire both holds in order. If either acquisition fails, stop. Release only a hold newly acquired in this attempt with `ob lease release <resource> --holder <same-holder>`. Preserve pre-existing holds. Never force a live holder.

```
ob lease acquire ticket:<n> --holder sentinel-<team> --ttl 1800   # <n> = the row's ticket ref (a per-project ref, else the bare number); --holder architect-<team> when the architect gates a spike's report PR
ob lease acquire worktree:<builder-wt> --holder sentinel-<team> --ttl 1800
```

Only for a build awaiting the gating seat's stamp after the human said land, [verify acceptance](../ob-acceptance-review/SKILL.md#verify-before-handoff-and-merge) first. Require the builder's tier rating and reason and the §1 report path (omit only the report flag for private omnibus). For a permitted no-diff handoff use its verification in place of PR CI. For authorized PR-less outages apply the [outage substitutions](outage.md) before stamping. Stop if evidence is missing.

```
# only when the row is NOT already handed-off and the human has said land:
ob spinoff handoff <n> --no-note --tier-fit <rating> --tier-fit-why "<reason>" [--report <file>]   # not for a spike's report PR; the CI guard applies: stamp only once the PR head's CI is green
# a needs-human build is refused without --owner-yes: add it only after the lead's yes to this build
# then, handed off by you or by the builder:
ob spinoff phase <n> gating        # not for a spike's report PR; the gate has started: the row leaves "Waiting for the sentinel"
```

Same `--holder` on every later lease command. On every successful build send-back release both gating holds under that holder. Retain and renew them on failure or pending architect direction. Heartbeat on a long gate. **`--no-note` whenever the gating seat
stamps:** the note goes to the team's sentinel, which is either you (a message to yourself, delivered after the land)
or a thread that would then try to gate a PR you are already gating. A builder's own handoff keeps announcing: that note is how the
sentinel learns the PR exists.
