import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalogProblems } from "../src/skill-catalog";

const repoSkills = join(import.meta.dir, "..", "..", "..", "skills");
const scratch = mkdtempSync(join(tmpdir(), "skill-catalog-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

type Skill = { folder: string; header?: string; policy?: string; indexed?: boolean };

function catalog(label: string, skills: Skill[], extraRows: string[] = []): string {
  const dir = join(scratch, label);
  mkdirSync(dir, { recursive: true });
  const rows: string[] = [];
  for (const skill of skills) {
    mkdirSync(join(dir, skill.folder), { recursive: true });
    const header = skill.header ?? `name: ${skill.folder}\ndescription: Does a thing`;
    writeFileSync(join(dir, skill.folder, "SKILL.md"), `---\n${header}\n---\n\nBody.\n`);
    if (skill.policy !== undefined) {
      mkdirSync(join(dir, skill.folder, "agents"), { recursive: true });
      writeFileSync(join(dir, skill.folder, "agents", "openai.yaml"), skill.policy);
    }
    if (skill.indexed !== false) rows.push(`| \`${skill.folder}\` | Does a thing |`);
  }
  rows.push(...extraRows.map((name) => `| \`${name}\` | Does a thing |`));
  writeFileSync(join(dir, "README.md"), `# Skills\n\n## What is here\n\n| Skill | What it does |\n|---|---|\n${rows.join("\n")}\n\n## Credits\n\n| \`not-a-skill\` | ignored |\n`);
  return dir;
}

const explicitOnly = (folder: string) => `name: ${folder}\ndescription: Opt-in only\ndisable-model-invocation: true`;

describe("skill catalog check", () => {
  test("the repo's skills folder is in step", () => {
    expect(catalogProblems(repoSkills)).toEqual([]);
  });

  test("a clean catalog with no name prefix and an unquoted colon in a description passes", () => {
    const dir = catalog("clean", [
      { folder: "plain-skill", header: "name: plain-skill\ndescription: Plans work: drills, then dispatches" },
      { folder: "folded", header: "name: folded\ndescription: >\n  Spans two\n  lines" },
      { folder: "quoted", header: `name: "quoted"\ndescription: 'Quoted value'` },
      { folder: "opt-in", header: explicitOnly("opt-in"), policy: "policy:\n  allow_implicit_invocation: false\n" },
    ]);
    expect(catalogProblems(dir)).toEqual([]);
  });

  const broken: Array<[string, Skill[], string[], string]> = [
    ["name mismatch", [{ folder: "alpha", header: "name: beta\ndescription: x" }], [], 'alpha: frontmatter name "beta", expected "alpha"'],
    ["empty description", [{ folder: "alpha", header: "name: alpha\ndescription: \"\"" }], [], "alpha: frontmatter description is missing or empty"],
    ["empty folded description", [{ folder: "alpha", header: "name: alpha\ndescription: >" }], [], "alpha: frontmatter description is missing or empty"],
    ["unparsable openai.yaml", [{ folder: "alpha", header: explicitOnly("alpha"), policy: "policy: [\n" }], [], "alpha: agents/openai.yaml is not valid YAML"],
    ["explicit-only without openai.yaml", [{ folder: "alpha", header: explicitOnly("alpha") }], [], "alpha: disable-model-invocation is true but agents/openai.yaml is missing"],
    ["explicit-only with policy true", [{ folder: "alpha", header: explicitOnly("alpha"), policy: "policy:\n  allow_implicit_invocation: true\n" }], [], "alpha: disable-model-invocation is true but agents/openai.yaml policy.allow_implicit_invocation is not false"],
    ["folder missing from index", [{ folder: "alpha", indexed: false }], [], 'alpha: not listed in the README.md "What is here" table'],
    ["index row with no folder", [{ folder: "alpha" }], ["ghost"], 'ghost: listed in the README.md "What is here" table but has no folder'],
  ];
  for (const [label, skills, extra, problem] of broken) {
    test(`${label} gives exactly one problem`, () => {
      expect(catalogProblems(catalog(label.replaceAll(" ", "-"), skills, extra))).toEqual([problem]);
    });
  }

  test("a copy of an explicit-only repo skill without its openai.yaml fails", () => {
    const dir = join(scratch, "swarm-copy");
    cpSync(join(repoSkills, "ob-swarm"), join(dir, "ob-swarm"), { recursive: true });
    rmSync(join(dir, "ob-swarm", "agents", "openai.yaml"));
    writeFileSync(join(dir, "README.md"), "## What is here\n\n| `ob-swarm` | x |\n");
    expect(catalogProblems(dir)).toEqual(["ob-swarm: disable-model-invocation is true but agents/openai.yaml is missing"]);
  });
});
