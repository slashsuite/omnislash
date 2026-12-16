import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function composeFacts(root: string): string {
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  const facts = read("FACTS.md");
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
    if (!entry?.startsWith(prefix) || !entry.slice(prefix.length).trim() || extra.length) {
      throw new Error(`${path}: expected exactly one definition of ${key}`);
    }
    return entry;
  });
  return `${facts.trimEnd()}\n\n${entries.join("\n")}\n`;
}

if (import.meta.main) process.stdout.write(composeFacts(join(import.meta.dir, "..")));
