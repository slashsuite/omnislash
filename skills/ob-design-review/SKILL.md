---
name: ob-design-review
description: "Independently challenge a Muse design before lead confirmation. Check an existing review before drilling the approved design."
---

**Reviewer · design** · Follow [team and communication rules](../ob-cli/team.md).

# Design review

## Check the handover

Use the private exploration folder from [Muse](../ob-muse/SKILL.md). Compare the current design and views with the last review under the rerun rules below. Require an explicit lead yes for that version after review. For a [tiny idea](../ob-muse/SKILL.md#show-the-design-before-anyone-builds-it) require only the written design and yes. If anything is missing, stale or ambiguous, return it to the design discussion before drilling. Reuse a current pass.

## Run during exploration

Work in the exploration folder under Muse's privacy and question rules. Redact secrets and personal details in review inputs, including captures and ticket exports. In `review-N.md` identify the reviewed version by recording the SHA-256 of the Design section alone and the relative path and SHA-256 of each applicable view. Exclude Lead's words and administrative notes from the digest. Compare subsequent lead messages for changed decisions even when hashes match. Record any changed decision in Design and rerun before approval.

Resolve `job.design-review` through [model routes](../ob-cli/model-routes.md). Require a different model family from the actual design author. Skip same-family entries even when the configured primary or a fallback. If none qualifies, report the blocker and keep the design unapproved.

In T3 use a fresh `delegate_task` reviewer with that exact selection only under enforced read-only access. Stop and report missing isolation. Outside T3 use a read-only harness capable of the same selection and inputs. Never switch providers on a harness error. Include the selected and actual reviewer IDs and author family in `review-N.md`.

Save a screenshot of each mock-up state in `mockups/` (for example with `html_render`, else with the preview or browser tool you have). Give the reviewer the `mockups/*.html` files too. If you cannot take a screenshot, the reviewer reads the HTML instead. Save the output of `ob list --open --project <project>` for each affected project in the folder. Save the `ob show <ref>` output of each related open ticket there too. Give the reviewer `design.md`, the diagrams, the screenshots, those ticket lists and ticket bodies. Give it read access to each affected project checkout. Keep your own verdict out of the prompt.

Ask the reviewer to check all five points.

1. The design includes every current lead decision. No current decisions contradict each other.
2. Each stage has a responsible person, an entry, an exit and a done check.
3. The diagrams match the design and mock-ups. A person can read them.
4. The design does not duplicate or conflict with open tickets or existing code, except where it names what it extends or replaces.
5. The design contains nothing unsafe or unlawful.

Ask the reviewer to mark each finding as a blocker or a non-blocker. Ask it to name any check it could not complete.

Save each review and its outcomes in `review-N.md`. Take each finding to the lead one at a time with the question tool. Record the lead's answers and decisions in `design.md`.

Fix each safety or legal blocker, or show the lead why it does not apply with the question tool. Record that in `review-N.md`, then run the review again. Give the fresh independent reviewer the original blocker, disposition and revised evidence, even if the route changed. Record its explicit agreement in the new review before closing that blocker. A lead downgrade of another blocker closes it without a rerun. The lead can downgrade any other blocker with a reason. Record that reason.

Run the review again after any change to product behaviour, decisions, diagrams or mock-ups. Recording lead messages, answers and downgrade reasons does not by itself make a review out of date. An answer that changes behaviour or a decision does. Give the next reviewer the recorded downgrades. It keeps each one unless the design under it changed. **The last review must cover the current design, complete every check and leave no blocker open.**

If no reviewer can run or a check remains incomplete, tell the lead. Offer to keep exploring, wait or park the idea. Do not hand it over.
