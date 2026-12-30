---
name: ob-project-create
description: Create a project in Projects (a PRJ request at Intake) and answer its form and Intake questions from what the lead already said. Use when a muse or the lead wants a new Projects project, or asks about a PRJ request's fields, privacy (POPIA), overlap, budget or roles. Not for scaffolding a repository (ob-new-project).
---

Follow [team and communication rules](../ob-cli/team.md).

A Projects project is a `PRJ-<n>` request that moves through stages. `ob-new-project` is different: it makes a repository.

## Before you create

1. Check `ob project --help` and use only the commands it lists. If the installed `ob` has no `project create`, run `bun apps/cli/src/index.ts` from a clean OmniSlash checkout at `origin/main`. Do not switch or pull a checkout someone is working in. With no such checkout, tell the lead and stop.
2. Look for the same project with `ob release list`, which lists live PRJ projects by their releases. Do not create it twice. The create command also refuses a repeated title in one workspace.
3. Read the record: `design.md` in a muse session, else the conversation. Outside a muse session, keep the record in `$TMPDIR/prj-<name>.md`, with a **Design** section.
4. If the lead could mean a repository instead of a PRJ project, ask which.

## Answer from the discussion first

- Answer what only the lead knows, such as budget or roles, from what the lead already said. Ask only what you cannot settle, one question at a time (`ob-ask-one-by-one`).
- Label a lead's estimate as an estimate. Write `unknown` for a value nobody has given. Never invent one. `safeExample` is the exception: make one up, with no real data.
- Answer overlap from `ob` and the checkouts, not from the lead's silence.
- For privacy (POPIA), assess whether it applies from the design before you ask the lead anything. List the data the design stores, reads or sends. Say that no POPIA requirement applies only when none of that data relates to an identifiable living or juristic person. If the lead says none applies but the data shows otherwise, show the conflict and ask. When none applies, do not ask the lead to pick checklist items. If a check still needs an entry, propose "not applicable" with the reason.
- Show each answer with the words or data it rests on, and record it under **Design** in the record.

## Create it

Write a JSON file under `$TMPDIR` with these fields. All are text.

| Field | Meaning |
|---|---|
| `title` | Short name of the project |
| `business` | The business or team it is for |
| `problem` | What is wrong today |
| `whoToday` | Who does the work today |
| `volume` | How often the work happens |
| `timePerItem` | Optional. Time for one item |
| `success` | How the lead knows it worked |
| `safeExample` | An invented example, with no client or personal data |
| `workspace` | `live` for a real project, `test` for a trial |

Take the requester's sign-in email from `ob profile search email` and confirm it with the fields. Show the fields to the lead and wait for an explicit yes. Then run `ob project create <file.json> --by <requester's sign-in email>`. It needs admin access; if access is refused, report it and stop. Confirm the result with `ob project show PRJ-<n>`; that command does not show the field text, so open the returned page link to check it. If you cannot sign in, say that the field text is unchecked. Give the lead the link: the returned `path` on `https://omnislash.madangryscientist.com:5070`.

## After it exists

- `ob project show` lists the open checks. Answer each as above.
- Save an answer with a command only when `ob project --help` lists one. Until then, keep it in the record and tell the lead that the PRJ request does not show it yet.
- You may propose an answer. Never sign, approve or move a stage for a person without that person's yes for that exact action.
- In a muse session, send nothing here: add the `PRJ-<n>` and link to the muse's one hand-over message, after the lead's completion yes. Otherwise send them and the recorded answers with `ob send <team> architect --body-file <file> --from <your id>`; `git config ob.team` or `ob t3 team list` names the team.
