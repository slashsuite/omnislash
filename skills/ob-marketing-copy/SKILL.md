---
name: ob-marketing-copy
description: Write or change the copy on any marketing site of an ob project (slashslash.build, the Hack Cove site, future ones). Facts first, then an outline the owner approves in a copy file in the repo, several independent drafts, a persona knockout, the owner's pick, and a builder who transcribes it word for word. Use for a new page, a rewrite, a headline, a pitch, a product claim or a share card on a marketing site, or when a ticket asks a builder to write site copy.
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

# ob-marketing-copy

Copy written by a model alone came out poor, with four faults: facts and clarity, voice, structure, and pitch and audience. The causes, seen across the copy PRs of the Slash sites: builders wrote copy straight into code as part of feature work with no brief, there were no agreed facts per product (facts drifted: a developers page still called PixelSlash "open source (MIT)" a week after it moved to Elastic 2.0), tests policed wording and not meaning, and model personas were the only review. This process is the answer: copy that is reviewed and that makes sense.

**Marketing copy** is every word a visitor reads on a marketing site: headlines, the pitch, section text, product claims, calls to action, the footer line, the share card and the meta description. In-app UI strings are not marketing copy.

The architect of the team that owns the site runs this skill (the muse may run steps 1 and 2 with the owner). Each step ends on the approval named in it; the next step starts only after that approval. Ask every approval with the question tool, one question per call (`ob-ask-one-by-one`). No em or en dashes anywhere: not in the copy file, the drafts, the tickets or the copy. Never use the word Tesla, as a name, comparison or metaphor, anywhere: not in the copy file, the drafts, the posts, the tickets or the copy, because it makes people very upset these days. This holds for every draft post too, such as the release posts of the marketing queue. Nor is it a comparison for any product: the Slash angle is "built for agents from the ground up, not bolted on".

**Never WhatsApp:** no marketing material names WhatsApp, not as a source, an integration or an example, even where a product's facts list it.

**A claim against a rival needs proof in the facts first:** a line that sets a product against another (OmniSlash against Jira and Linear) is written only once `FACTS.md` states what the product does that the rival does not, checked against the rival as it is today (Linear already lets agents take issues; Jira has Rovo).

## 1. Facts

Every product the page talks about has a `FACTS.md` at its repo root, beside the README, in the standard format (what it is, today, planned, licence, where it runs), checked against `main` at a stated SHA.

- Read each one on `origin/main` of its repo. A product with no `FACTS.md`, or one whose stated SHA is behind a change to what the product does, gets a facts ticket on its own tracker and this run waits for it.
- The facts are the only source of claims. A draft may say less than the facts; it never says more.

**Done when:** every product the page names has a current `FACTS.md` that the owner approved (its facts ticket records their yes).

## 2. Message and outline, in a copy file

**Never a Claude Doc or any Claude artifact, in any repo.** Write one Markdown file per page in the site's repo, `docs/copy/<page>.md`, on a `docs/copy-<page>` branch with its PR, headed `<site> <page>: copy`, with:

- **Audience:** who lands on this page and what they came for, drawn from the repo's five personas (`docs/personas/`).
- **The one thing** a visitor takes away, in one sentence.
- **Section order:** each section's job in one line, and which facts it draws on (by product and heading in `FACTS.md`).
- **The one headline's job:** the page has one headline, used in the h1, the footer and the share card alike.

No prose yet. Send the owner the file's path and PR link and ask whether the outline is approved; on a no, revise the file and ask again.

**Done when:** the owner has said yes to the outline as it stands.

## 3. Several drafts

Write at least three drafts, each from a separate run in its own T3 delegate (`delegate_task` on the model `ob models get job.marketing-draft` prints, so the architect stays free to take messages; if that route prints nothing, stop and tell the owner; read its output as ob-architect's Measure twice says: entries in order, moving to the next only on a model error; if an entry's provider `delegate_task` cannot run, stop and tell the owner) that gets only the approved outline, the `FACTS.md` files and its own **style brief**, and never sees another draft. Give each run a different style brief (for example: plain and direct; warm and story led; terse and technical), and say in each brief: no claim beyond the facts, no em or en dashes, never the words Tesla or WhatsApp, one headline.

Add each draft to the copy file as its own section, labelled with a neutral letter (Draft A, B, C), and keep the style briefs, without their ban lists, in a section of their own at the end.

**Done when:** the copy file holds three or more complete drafts, each covering every section of the outline, each checked line by line against the facts (a claim the facts do not back is cut before the knockout).

### AI tells: cut them from every draft

AI-sounding text is the worst red flag. Before the knockout, each draft is checked line by line and rewritten where it has one:

- An em dash or en dash, or a hyphen used as one.
- A trailing "-ing" phrase that adds no fact ("..., highlighting its speed").
- "Not just X, but Y". State the point.
- Ideas forced into threes.
- "Serves as", "stands as", "boasts", "features" where "is" or "has" works.
- The words additionally, crucial, delve, enhance, foster, landscape, pivotal, showcase, testament, underscore, vibrant, leverage, utilize, seamless, robust.
- Abstract nouns where a concrete word exists: paradigm, ecosystem, north star, flywheel, journey.
- A vague source ("experts say"), praise openers, and a closing line that could end any other page.
- A sentence that could appear unchanged on another product's site. Name the mechanism or the number instead.

## 4. Persona knockout

The repo's five personas judge the drafts in a persona knockout: candidates shown as neutral letters, every match played in both orders, the user base question first. Use the personas as they are; this run does not edit them.

Put the result in the copy file (the winner, each persona's vote and reasons, and the finalists). The panel advises; it does not decide.

**Done when:** the knockout record is in the copy file and names a winner and a runner up.

## 5. The owner picks and edits

Ask the owner which draft they take (the winner first, the runner up second, with the copy file's path). They edit it in the copy file as much as they like. Then ask them whether the text in the copy file is final.

**Done when:** the owner has said the copy file's text is final. That text, as it stands at their yes, is the approved copy, committed and pushed to the copy file's PR. The architect merges that PR as its own (`ob-land`); step 6 does not wait for it.

## 6. Transcription by a builder

Ticket the change on the site's tracker and dispatch it like any other ticket (`ob-architect`: drill, Done when, measure twice). The ticket carries:

- the approved copy pasted in full into its body, section by section, with where each piece goes (file and component), so the builder works from the ticket alone;
- the rule: transcribe it word for word, with no rewording, trimming, reordering or added words; a line that will not fit the layout is reported back, never edited to fit;
- `## Done when`: the live page's text matches the approved copy exactly (a test or a diff of the rendered text against the ticket's text), the headline is the same in the h1, the footer and the share card, and the site's facts check passes where the site has one.

After the merge, read the live page against the copy file once, and tell the owner only if it differs.

**Done when:** the live page carries the approved copy word for word.

## Feature work and copy

A feature PR changes no marketing copy. When a feature needs new words on a marketing site, it ships with the copy as it was, and the builder names the gap in its handoff; the architect runs this skill for it. The builder rule lives in `ob-spinoff` step 1.
