import { expect, test } from "bun:test";

const skill = (name: string) => Bun.file(new URL(`../../../skills/ob-${name}/SKILL.md`, import.meta.url)).text();

test("spike guidance separates reviewed answers from owner decisions", async () => {
  const [planning, building, morning, handoff, routing, landing] = await Promise.all(
    ["architect", "spinoff", "good-morning", "spinoff-handoff", "sentinel", "land"].map(skill),
  );
  const guidance = [planning, building, morning, handoff, routing, landing].join("\n");
  expect(guidance).not.toMatch(/stops at its .## Box|running out of box|limit, in time|merge that PR like a chart|neither tag does not wait|spike reworked:|passes on a spike's note|sentinel forwards (it|the new note)|forward a spike handoff once/i);
  for (const text of [planning, morning]) {
    expect(text).toContain("needs-owner for-owner");
    expect(text).toMatch(/feedback.*untag .*needs-owner` only/i);
    expect(text).toMatch(/no PR/i);
  }
  expect(building).toMatch(/last `claims-review: .*0 open/);
  expect(building).toContain("same commit");
  expect(handoff).toContain("cannot authorize spike closure");
  for (const text of [routing, landing]) {
    expect(text).toMatch(/directly to the architect/i);
    expect(text).toMatch(/legacy sentinel-only.*once/i);
  }
});
