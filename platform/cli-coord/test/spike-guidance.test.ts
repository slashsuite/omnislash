import { expect, test } from "bun:test";

const skill = (name: string) => Bun.file(new URL(`../../../skills/ob-${name}/SKILL.md`, import.meta.url)).text();

test("spike guidance separates reviewed answers from owner decisions", async () => {
  const skills = await Promise.all(
    ["architect", "spinoff", "good-morning", "spinoff-handoff", "sentinel", "land"].map(skill),
  );
  const guidance = skills.join("\n");
  expect(guidance).not.toMatch(/stops at its .## Box|running out of box|limit, in time|merge that PR like a chart|neither tag does not wait|spike reworked:|passes on a spike's note|sentinel forwards (it|the new note)|forward a spike handoff once/i);
});

test("review decisions identify the answer before any irreversible action", async () => {
  const plan = (await skill("architect")).split("### Spikes")[1]!.split("\n### ")[0]!;
  expect(plan).toMatch(/handoff timestamp and row.*Decisions.*head SHA/);
  expect(plan).toMatch(/direct decisions.*before untagging, merging or closing/);
  expect(plan).toMatch(/Feedback.*untag .*needs-owner` only.*keep .*for-owner.*same builder/);
  expect(plan).toMatch(/legacy.*ob tag .*for-owner needs-owner/);
});

test("daily review protects legacy answers and identifies same-commit changes", async () => {
  const morning = await skill("good-morning");
  expect(morning).toMatch(/for-owner.*missing.*legacy.*architect.*tag repair/);
  expect(morning).toMatch(/handoff timestamp.*question, decision note and relay.*same commit/);
  expect(morning).toMatch(/Accept or drop.*untag .*needs-owner for-owner/);
});

test("report failure reinstates the hold before sending work back", async () => {
  const landing = await skill("land");
  expect(landing).toMatch(/ob tag <spike> for-owner.*invalidate acceptance.*same builder.*claims review.*fresh owner acceptance/);
  expect(landing).toMatch(/before merging or closing.*handoff timestamp.*head SHA/i);
});

test("initial and revised reports require CI and a reviewed answer", async () => {
  const build = (await skill("spinoff")).split("## 2. COMMIT")[0]!;
  expect(build).toMatch(/initial and revised report PRs.*green CI.*last .*claims-review: .*0 open/);
  expect(build).toMatch(/cleared .*needs-owner.*for-owner.*handoff.*same commit/);
  expect(build).toMatch(/direct decisions.*ob note.*relay/);
});

test("only legacy inbox deliveries need forwarding", async () => {
  const routing = await skill("sentinel");
  expect(routing).toMatch(/directly to the architect.*legacy sentinel-only.*forward it once/i);
});

test("human build handoff stops at spike detection", async () => {
  const steps = (await skill("spinoff-handoff")).split("## Steps")[1]!;
  expect(steps.split("\n2.")[0]).toMatch(/ob show .*spike.*stop here/i);
  expect(steps).toMatch(/5\. .*sentinel gates and merges/);
});

test("report review and build verdicts have separate landing rules", async () => {
  const plan = await skill("architect");
  const landing = await skill("land");
  expect(plan).not.toContain("`blocked`, `partial` or a missing verdict still does not land");
  expect(plan).toMatch(/accepted spike report PR.*ob-land.*without a build verdict/);
  expect(landing).toContain("Skip the missing-verdict and ops-only checks");
  expect(landing).not.toContain("After handoff the gating seat owns this.");
  expect(landing).toMatch(/never rebase in the gating seat.*invalidate acceptance.*original builder/);
});

test("interrupted report landing resumes deployment before closure", async () => {
  const report = (await skill("land")).split("**A spike's report PR.**")[1]!.split("\n\nExcept")[0]!;
  expect(report).toMatch(/ob issue landed.*resume the full step 5.*deployment/);
  expect(report).not.toMatch(/ob issue landed.*go to step 5's `ob close`/);
  expect(report).toMatch(/Step 5:.*recovery.*deployment of the merged SHA.*confirm success.*recheck acceptance.*ob close/i);
});
