import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Reads the frontmatter of a SKILL.md line by line. A YAML parser rejects an
 * unquoted description that holds ": ", and the providers load such skills.
 */
function frontmatter(text: string): Map<string, string> | null {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return null;
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
  if (end < 0) return null;
  const keys = new Map<string, string>();
  const body = lines.slice(1, end);
  for (const [i, line] of body.entries()) {
    const match = /^([A-Za-z0-9_-]+):(?:\s+(.*))?$/.exec(line);
    if (!match) continue;
    let value = (match[2] ?? "").trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) value = value.slice(1, -1);
    // A block scalar (">", "|-") takes its text from the indented lines below it.
    if (/^[>|][+-]?$/.test(value)) {
      const rest = body.slice(i + 1);
      const stop = rest.findIndex((next) => next.trim() !== "" && !/^\s/.test(next));
      value = (stop < 0 ? rest : rest.slice(0, stop)).join(" ").trim();
    }
    keys.set(match[1]!, value);
  }
  return keys;
}

/** Skill names listed in the "What is here" table of the skills README. */
function indexNames(readme: string): string[] {
  const names: string[] = [];
  let inSection = false;
  for (const line of readme.split(/\r?\n/)) {
    if (line.startsWith("## ")) inSection = line.trim() === "## What is here";
    else if (inSection) {
      const match = /^\|\s*`([^`]+)`\s*\|/.exec(line);
      if (match) names.push(match[1]!);
    }
  }
  return names;
}

type Policy = { policy?: { allow_implicit_invocation?: unknown } };

/**
 * Lists every way the skills folder, each skill's frontmatter, its explicit-only
 * policy and the README index are out of step. Empty when the catalog is clean.
 */
export function catalogProblems(skillsDir: string): string[] {
  const problems: string[] = [];
  const folders = readdirSync(skillsDir)
    .filter((name) => statSync(join(skillsDir, name), { throwIfNoEntry: false })?.isDirectory() && existsSync(join(skillsDir, name, "SKILL.md")))
    .sort();
  for (const folder of folders) {
    const keys = frontmatter(readFileSync(join(skillsDir, folder, "SKILL.md"), "utf8"));
    if (!keys) {
      problems.push(`${folder}: SKILL.md has no frontmatter`);
      continue;
    }
    const name = keys.get("name");
    if (name !== folder) problems.push(`${folder}: frontmatter name ${name ? `"${name}"` : "is missing"}, expected "${folder}"`);
    if (!keys.get("description")) problems.push(`${folder}: frontmatter description is missing or empty`);
    if (keys.get("disable-model-invocation") === "true") {
      const yaml = join(skillsDir, folder, "agents", "openai.yaml");
      if (!existsSync(yaml)) problems.push(`${folder}: disable-model-invocation is true but agents/openai.yaml is missing`);
      else {
        let metadata: Policy | null;
        try {
          metadata = Bun.YAML.parse(readFileSync(yaml, "utf8")) as Policy | null;
        } catch {
          problems.push(`${folder}: agents/openai.yaml is not valid YAML`);
          continue;
        }
        if (metadata?.policy?.allow_implicit_invocation !== false)
          problems.push(`${folder}: disable-model-invocation is true but agents/openai.yaml policy.allow_implicit_invocation is not false`);
      }
    }
  }
  const readme = join(skillsDir, "README.md");
  const listed = existsSync(readme) ? indexNames(readFileSync(readme, "utf8")) : [];
  for (const folder of folders) if (!listed.includes(folder)) problems.push(`${folder}: not listed in the README.md "What is here" table`);
  for (const name of listed) if (!folders.includes(name)) problems.push(`${name}: listed in the README.md "What is here" table but has no folder`);
  return problems;
}
