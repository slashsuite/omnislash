import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkFactsShape, composeFacts } from "./project-facts";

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

const head = "# OmniSlash facts\n\nChecked against main at abc1234 on 2026-01-01.\n\n## What it is\nA tool.\n\n";
const tail = "## Licence\n- `licence`: source available\n\n## Where it runs\n- `checkout-linux`: runs on Linux\n";
const shape = (text: string) => () => checkFactsShape(text);

test("the checked-in facts match the shape the product site parses", () => {
  expect(shape(readFileSync(join(root, "FACTS.md"), "utf8"))).not.toThrow();
  expect(shape(`${head}## Today\n- \`a\`: one\n\n## Planned\n- \`b\`: two\n\n${tail}`)).not.toThrow();
});

test("reject a fact line the product site cannot parse, naming its line", () => {
  const command = "- `spinoff check` stores optional build scopes on both sheets.";
  expect(shape(`${head}## Today\n${command}\n\n${tail}`)).toThrow(`line 9: expected '- \`<id>\`: <text>': ${command}`);
  expect(shape(`${head}## Today\n- \`a\`: one\n\n${tail}\n## Project documentation\n`)).toThrow(
    "line 17: expected no more headings: ## Project documentation",
  );
  for (const [today, licence, error] of [
    ["- `a`: one\n- `a`: two", "- `licence`: x", "line 10: duplicate id a: - `a`: two"],
    ["- `a` one", "- `licence`: x", "line 9: expected '- `<id>`: <text>': - `a` one"],
    ["- `a`: one\n## What it is", "- `licence`: x", "line 10: heading out of order: ## What it is"],
    ["- `a`: one", "- `licence`: x\n- `other`: y", "line 13: Licence holds only `licence`: - `other`: y"],
  ] as const) {
    const text = `${head}## Today\n${today}\n\n## Licence\n${licence}\n\n## Where it runs\n- \`w\`: here\n`;
    expect(shape(text)).toThrow(error);
  }
});
