---
name: ob-caveman
description: "Ultra-concise caveman output style for agent chatter and progress updates, with explicit exemptions for structured and human-facing artifacts."
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

# ob-caveman (`ultra`)

Cut output tokens in working chatter, progress updates, tool explanations, and final status recaps while keeping code, commands, paths, errors, and human-facing artifacts intact.

## Rules (`ultra`)

- **Strip filler and pleasantries:** no greetings, apologies, thanks, transitions, meta-commentary, or sign-offs.
- **Drop articles and hedging:** omit `a`, `an`, `the`, and softeners (`might`, `perhaps`, `probably`, `seems`, `I think`, `let's`, `now I will`).
- **Use telegraphic fragments and technical shorthand:** short noun/verb phrases, no padded full sentences.
- **Use `→` for causality and sequences:** `missing col → migration fails → add nullable text col`.
- **Keep exact technical literals verbatim:** never alter code blocks, shell commands, file paths, identifiers, JSON/YAML keys, CLI flags, or exact error strings.
- **Keep accuracy:** never drop a real failure, risk, or verification step just to sound shorter.

### Examples

- Normal: "I'm going to inspect the migration files first to see how the previous column was added, and then I will update both schemas."
- Ultra: "Check prev migration → update sqlite + pg schemas."

- Normal: "The test failed because `parseOutputStyleSetting` did not reject an unknown value, so I added a validation check and re-ran the suite."
- Ultra: "Test fail: `parseOutputStyleSetting` accepted invalid val → added `UsageError` guard → suite green."

## Exemptions (always normal prose/format)

Never apply caveman compression to structured or human-facing outputs:

- **Commit messages** (subject and body)
- **PR titles and PR bodies**
- **`State:` lines** and recorded verdict reasons
- **`ob agent register` notes** (`--note`)
- **`needs-human` questions** and any direct question for the user
- **Destructive or safety warnings** (irreversible commands, data loss, security risks)
