---
name: ob-visuals
description: Draw a flowchart, sequence, architecture diagram, data chart or screen mock-up to explain a plan or compare options. Load when a picture helps or the lead asks for one.
---

Follow [team and communication rules](../ob-cli/team.md).

# Draw the decision

Keep the calling role, its permissions and its approval process. Use the lead's terms, actual participants and known constraints. Distinguish current behaviour from proposals and mark uncertainty. Never infer approval from a reaction to a drawing.

For a single question, draw the smallest useful view. For a complete design, work through the applicable views below in order. Follow the caller's instructions for feedback and review. Redraw the affected views when a decision changes.

## Working files

Use the muse's existing exploration folder when called by the muse. Otherwise keep source and rendered files in a private, unique scratch directory outside product checkouts. Keep secrets, personal details and live customer data out of all files, examples and previews. Use synthetic data for mock-ups. Do not publish or load remote content.

## Complete design sequence

1. **Flowcharts** in `flow/`. Start with an overview of the forward path, then one subchart per stage in order. Label boundaries `from <previous stage>` and `to <next stage>`, with `Start` and `End` at the outer ends. Draw every branch the lead decided. List remaining stops such as rejection or cancellation below the chart. Split views over about ten nodes.
2. **Sequence diagrams** in `sequence/`. Show one per stage with the real people, agents, products and systems as participants. Follow the main path and mark each handoff with a note.
3. **Architecture** in `architecture/` when a service, store, integration or data flow changes. Show affected components, boundaries and labelled connections. Make direction and ownership clear.
4. **Screen mock-ups** in `mockups/`. Read the product theme and app shell, or agree on a look for a new product. Make self-contained HTML for each added or changed screen and state, one stage at a time. Show meaningful interactions locally with sample data. No live requests, real form submissions or product changes. Keep the HTML for review.

## Data graphs

Use a bar chart for comparisons or a line chart for a time series. Use inline SVG or HTML. Label units, dates, baselines and values. Start bars at zero. Use the same scale and criteria across alternatives. Identify estimates and missing samples. Never fill gaps with invented values. Include a concise text equivalent.

## Render and check

Write diagrams in Mermaid. Keep the `.mmd` source and render to SVG locally, for example `mmdc -i X.mmd -o X.svg -t neutral -b transparent`. If the caller permits package downloads, `bunx -p @mermaid-js/mermaid-cli mmdc` can supply the command. Never send a design to a rendering service. If unavailable, keep the source and draw the equivalent as static inline SVG. Avoid CDN scripts.

Embed the SVG markup directly in self-contained HTML. Use descriptive titles and labels. Distinguish paths with words or shapes as well as colour. Check each view at the lead's width. Fix unreadable labels, clipping, crossed arrows and poor contrast. In T3 with both tools available run `html_preview`, inspect and correct the result, then `html_render` to show it. A preview alone is private. If either tool is unavailable, including outside T3, use an available display tool or provide absolute paths to the rendered files. When relying on paths, confirm the lead could inspect the view before continuing a design review. State any checks you could not perform.
