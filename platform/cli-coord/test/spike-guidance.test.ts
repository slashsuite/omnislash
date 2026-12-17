import { expect, test } from "bun:test";

const skill = (name: string) => Bun.file(new URL(`../../../skills/ob-${name}/SKILL.md`, import.meta.url)).text();

test("spike guidance separates reviewed answers from owner decisions", async () => {
  const skills = await Promise.all(
    ["architect", "spinoff", "good-morning", "spinoff-handoff", "sentinel", "land"].map(skill),
  );
  const guidance = skills.join("\n");
  expect(guidance).not.toMatch(/stops at its .## Box|running out of box|limit, in time|merge that PR like a chart|neither tag does not wait|spike reworked:|passes on a spike's note|sentinel forwards (it|the new note)|forward a spike handoff once/i);
});
