import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { composeFacts } from "./project-facts";

const root = join(import.meta.dir, "..");
const cli = "docs/project-facts/cli.md";
const dashboard = "docs/project-facts/ob-dashboard.md";

test("the checked-in root and both project facts compose in stable order", () => {
  const view = composeFacts(root);
  expect(view.startsWith(readFileSync(join(root, "FACTS.md"), "utf8"))).toBe(true);
  expect(view).toMatch(/- `cli-documentation`: .+\n- `ob-dashboard-documentation`: .+\n$/);
});

test("reject missing, stale or conflicting project facts", () => {
  const dir = mkdtempSync(join(tmpdir(), "project-facts-"));
  try {
    for (const path of ["FACTS.md", cli, dashboard, "apps/cli/README.md", "apps/ob-dashboard/README.md"]) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      copyFileSync(join(root, path), join(dir, path));
    }
    const check = () => composeFacts(dir);
    expect(check()).toEqual(composeFacts(root));
    const facts = readFileSync(join(dir, "FACTS.md"), "utf8");
    const header = readFileSync(join(dir, cli), "utf8").split("\n")[0];
    for (const [path, content, error] of [
      ["FACTS.md", facts.replace(cli, "missing.md"), "Missing link"],
      [cli, `${header}\n- \`cli-documentation\`: `, "exactly one"],
      [cli, `${header}\n- \`ob-dashboard-documentation\`: wrong owner`, "exactly one"],
      ["apps/cli/README.md", "changed", "fingerprint"],
      ["apps/ob-dashboard/README.md", "changed", "fingerprint"],
      ["FACTS.md", facts + "\n- `cli-documentation`: duplicate", "Conflicting"],
      [cli, readFileSync(join(dir, cli), "utf8") + "\n- `cli-documentation`: duplicate", "exactly one"],
    ] as const) {
      const file = join(dir, path);
      const original = readFileSync(file, "utf8");
      writeFileSync(file, content);
      expect(check).toThrow(error);
      writeFileSync(file, original);
    }
    copyFileSync(join(dir, cli), join(dir, dashboard));
    expect(check).toThrow("fingerprint");
    rmSync(join(dir, dashboard));
    expect(check).toThrow("ob-dashboard.md");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
