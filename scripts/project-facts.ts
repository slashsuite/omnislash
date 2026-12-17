import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SECTIONS = ["What it is", "Today", "Planned", "Licence", "Where it runs"];
const FACT = /^- `([a-z0-9-]+)`: (.+)$/;

/** Checks FACTS.md against the shape the product site parses; throws naming the line number and line. */
export function checkFactsShape(text: string): void {
  const fail = (n: number, line: string, why: string): never => {
    throw new Error(`FACTS.md line ${n}: ${why}: ${line}`);
  };
  const lines = text.split("\n").map((line, i) => ({ n: i + 1, line: line.trimEnd() }));
  const body = lines.filter(({ line }) => line !== "");
  const [title, checked, ...rest] = body;
  if (!title || !/^# \S.* facts$/.test(title.line)) fail(title?.n ?? 1, title?.line ?? "", "expected '# <name> facts'");
  if (!checked || !/^Checked against (.+?)\.?$/.test(checked.line)) {
    fail(checked?.n ?? 2, checked?.line ?? "", "expected 'Checked against <ref>'");
  }
  const seen = new Map<string, string[]>();
  let section = -1;
  let ids = new Set<string>();
  for (const { n, line } of rest) {
    if (line.startsWith("## ")) {
      const name = line.slice(3);
      const index = SECTIONS.indexOf(name, section + 1);
      if (index < 0) fail(n, line, section === SECTIONS.length - 1 ? "expected no more headings" : "heading out of order");
      for (const skipped of SECTIONS.slice(section + 1, index)) {
        if (skipped !== "Planned") fail(n, line, `missing section ${skipped}`);
      }
      section = index;
      ids = new Set();
      seen.set(name, []);
      continue;
    }
    if (section < 0) fail(n, line, "expected '## What it is'");
    const name = SECTIONS[section]!;
    seen.get(name)!.push(line);
    if (name === "What it is") continue;
    const id = FACT.exec(line)?.[1];
    if (!id) fail(n, line, "expected '- `<id>`: <text>'");
    if (ids.has(id!)) fail(n, line, `duplicate id ${id}`);
    ids.add(id!);
    if (name === "Licence" && (id !== "licence" || ids.size > 1)) fail(n, line, "Licence holds only `licence`");
  }
  for (const name of SECTIONS) {
    if (name !== "Planned" && !seen.has(name)) throw new Error(`FACTS.md: missing section ${name}`);
  }
  if (!seen.get("What it is")!.length) throw new Error("FACTS.md: What it is is empty");
  if (!seen.get("Licence")!.length) throw new Error("FACTS.md: Licence has no `licence` fact");
}

export function composeFacts(root: string): string {
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  const facts = read("FACTS.md");
  checkFactsShape(facts);
  const entries = ["cli", "ob-dashboard"].map((project) => {
    const path = `docs/project-facts/${project}.md`;
    const source = `apps/${project}/README.md`;
    const key = `${project}-documentation`;
    if (!facts.includes(`](${path})`)) throw new Error(`Missing link to ${path}`);
    if (facts.includes(`\`${key}\`:`)) throw new Error(`Conflicting root definition of ${key}`);

    const [header, entry, ...extra] = read(path).trimEnd().split("\n");
    const hash = createHash("sha256").update(read(source)).digest("hex");
    if (header !== `<!-- ${source} sha256:${hash} -->`) {
      throw new Error(`${path}: review ${source} before updating its fingerprint to ${hash}`);
    }
    const prefix = `- \`${key}\`: `;
    if (!entry?.startsWith(prefix) || extra.length) {
      throw new Error(`${path}: expected exactly one definition of ${key}`);
    }
    return entry;
  });
  return `${facts.trimEnd()}\n\n### Documentation facts\n\n${entries.join("\n")}\n`;
}

if (import.meta.main) process.stdout.write(composeFacts(join(import.meta.dir, "..")));
