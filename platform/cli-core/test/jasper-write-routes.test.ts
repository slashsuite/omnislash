import { expect, test } from "bun:test";

test("Plan and capability mutations stay behind their write entry points", async () => {
  const cwd = new URL("../../../apps/cli/src/", import.meta.url).pathname;
  const bypasses: string[] = [];
  for await (const file of new Bun.Glob("**/*.ts").scan({ cwd })) {
    const source = await Bun.file(cwd + file).text();
    if (file !== "commands/plan.ts" && file !== "scoping-save-planning.ts" && /\bplan(Add|Set|Resolve|Reopen)\s*\(/.test(source)) bypasses.push(file);
    if (file !== "capabilities.ts" && /\bcapabilityWrites\s*\[|\b(addCapability|setCapability|recordNeed|confirmNeed|proposeProvider)\s*\(/.test(source)) bypasses.push(file);
  }
  expect(bypasses).toEqual([]);
});
