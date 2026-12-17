import { expect, test } from "bun:test";

const skill = (name: string) => Bun.file(new URL(`../../../skills/ob-${name}/SKILL.md`, import.meta.url)).text();

test("dispatch guidance distinguishes opt-in admission from the default repo slot", async () => {
  const architect = await skill("architect");
  expect(architect).toContain("One builder per repo by default");
  expect(architect).toContain("dispatch the second one with `--parallel '<why>'`");
  const enabled = architect.split("\n\n").find(p => p.startsWith("**Enabled projects (scoped admission).**"));
  expect(enabled).toContain("ob config get scoped_admission_by_repo");
  expect(enabled).toContain("`--parallel` does not bypass admission");
  expect(enabled).toContain("ob spinoff overlap <ref> --explain-scope");
  expect(await skill("going-to-bed")).toContain("**Enabled projects (scoped admission)** in `ob-architect`");
  for (const role of ["spinoff", "sentinel"]) {
    const text = await skill(role);
    expect(text).toContain("**Build scope in every project** in `ob-architect`");
  }
});
