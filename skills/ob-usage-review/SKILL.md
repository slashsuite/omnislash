---
name: ob-usage-review
description: "Prepare the daily token and issues report for morning planning. Reuse it to explain usage, review previous changes and propose up to three measured improvements. Use for scheduled or requested usage reviews and breakdowns."
---

Follow [team and communication rules](../ob-cli/team.md).

# Daily usage and issues

For every direct or scheduled review, first run [morning planning step 0](../ob-morning-planning/SKILL.md) in review mode. Follow its routing even from another role. Only the owning thread proceeds, without subagents. When called by the planner for the report, start at Evidence here and return after Daily report without asking anything. When called for analysis, start at Later review.

## Evidence

Use Jasper's verified ledger where available. Otherwise use available T3 structured usage metadata and existing sanitized reports. Use only supported interfaces. Missing sources never delay delivery. Never run transcript-backed usage commands, CodeBurn or session scans. Never mine messages, prompts, bodies or filenames for attribution. Exclude secrets, private inbox data and uncertain privacy before aggregation, including related rows and closed work. Use only safe structured fields and established ticket and PR links. Keep raw material out of reports, HTML, notes and relays.

- Use Africa/Johannesburg (SAST). Compare yesterday from midnight inclusive to next midnight exclusive with the preceding local day. Show seven complete local days ending yesterday and today separately from midnight to a timestamped cutoff. Convert event timestamps before bucketing. A UTC daily control can be incomplete and even a complete one straddles local dates. Show its actual boundaries, completeness and reconciliation separately. Without finer evidence mark the local split unknown. Never prorate or substitute rolling totals.
- List dated coverage boundaries, observed-at time and last reliable update for Omarchy and MacBook Air across Codex, Claude and Antigravity, including absent combinations. Match stable event identities across mirrors, retries of ingestion and sources. Count real billed retries separately. Prefer verified coverage per slice. Never add overlapping host, provider, report, control or lifetime totals. Where duplicates cannot be ruled out, keep alternatives separate, flag duplicate risk and exclude disputed sums.
- Distinguish partial windows, stale or missing data, uncertain attribution, unavailable rates and verified zeros throughout. Show supported subtotals with coverage. Compare only matching windows, populations, definitions and pricing, naming exclusions. Suppress unsupported deltas, shares, efficiencies and savings. Use registered projects from `ob project list`, keep shared, unknown and outside-project work separate. Never allocate by guesswork.

## Daily report

In the live planner use T3 `html_preview` then `html_render`. Make a compact mobile view with headings, labeled values, accessible charts with text equivalents, keyboard-operable expandable ticket and PR detail and a short plain-language takeaway. Link ticket keys per team rules. If unavailable or failed before delivery, give the same information in readable text or tables. Follow step 0 for uncertain delivery. No questions here.

1. Lead with coverage, freshness and gaps. Show total tokens and disjoint fresh input, cached reads, cache writes and output. Identify included reasoning and cache components so nothing counts twice. Separate API-equivalent USD with rate source from actual subscription limits, weekly pace and reset where known.
2. Break down by machine, provider, model, project, role or stage, ticket and PR. Link outcomes to evidence. Label daily versus lifetime costs and show disjoint costs by token category where priced. Show delivery progress, distinct completions and comparable cost per completed item with denominator and basis. Count linked deliveries once. Leave the ratio unavailable for zero completions or incompatible coverage.
3. Within ticket detail show requested versus verified effective reasoning effort per request or turn across both machines and all three providers. Give each setting's native value, source and timestamp, actual provider and model, role, stage and complexity at that time. Preserve changes within mixed tickets, overrides, fallback, retries and resumed runs. Distinguish explicit adaptive or default, verified unsupported and unknown. A request alone cannot prove effective effort. Never infer it from reasoning token counts, complexity or current defaults. Show setting metadata only, never private reasoning.
4. Reconcile separate requested and effective breakdowns to the same deduplicated token and cost totals, including unknown buckets. Count each event once per breakdown. Never add the two views or count a mixed ticket again. Flag unexplained differences in both visual and text versions.
5. Highlight new, recurring and resolved issues, retries, regressions, blockers, unusual spend, data gaps and needed decisions. Give evidence, owner and next step or name the gap. Missing observations cannot prove resolution. Show progress on previous changes and up to three supported improvements using the criteria below.

## Later review

Reuse today's delivered report and its dated evidence reference, even on partial coverage. Never replay it or silently replace its numbers. If inaccessible, use matching safe aggregates for the same cutoff with discrepancies explicit, otherwise state the gap. For requested breakdowns expand only supported dimensions, including team, context bands or starts where measured. Aggregate personal work anonymously.

1. Check earlier focus decisions, existing improvement tickets and any existing levers log. Separate pending proposals from verified changes. Compare intended metrics before and after on like evidence. Report unchanged or unknown effects. Skip pending, declined, deferred or already answered proposals on resume.
2. Rank at most three concrete changes by measured API-equivalent cost affected. Require at least five percent of a comparable day's cost, cite dollars, share, evidence for the cause and a verification metric. Spend affected is no promise of savings. With insufficient evidence report gaps and propose none.
3. Check `ob list --tag morning:<today>` and existing project work before each [question](../ob-ask-one-by-one/SKILL.md). Link existing tickets instead of asking again. Ask separately to adopt, change, skip or defer each remaining improvement with a recommendation. Record decisions on today's focus item. For explicit adoption create or reuse a same-day project ticket tagged `morning:<YYYY-MM-DD>` with evidence, exact proposal and verification needed. Leave implementation, approvals and verification to the assigned owner. Never change live settings, routes, rules or focus here.
4. Close with one line per decision, ticket or gap. Record `Token review done <YYYY-MM-DD HH:MM>` with outcomes on the focus item once resolved or explicitly deferred, including a no-evidence result. Silence leaves a pending question. On reentry reuse completed work and return to the caller.
