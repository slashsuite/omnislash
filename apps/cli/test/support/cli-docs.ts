


import { readFileSync } from "node:fs";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "..");

const CLI_DOC_FILES = ["README.md", "docs/guide.md", "docs/commands.md", "CHANGELOG.md"] as const;

/** Every CLI doc file, concatenated. */
export function cliDocs(): string {
  return CLI_DOC_FILES.map((f) => readFileSync(join(CLI, f), "utf8")).join("\n");
}
