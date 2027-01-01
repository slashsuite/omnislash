import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkComments } from "./comment-policy.ts";

function check(source: string, path = "example.ts") {
  return checkComments(path, source);
}

test("documentation precedes code outside JSX", () => {
  for (const text of ["UTF-8", "Todo list shown in the sidebar.", "Summary with TODO later", "See APP-12 for details", "\n * @returns A value\n ", "概要"]) {
    expect(check("/** " + text + " */\nfunction f() {}")).toEqual([]);
  }
  expect(check("const a = [\n/** First code */\n'x',\n]")).toEqual([]);
  expect(check("declare function f(\n/** Input */\npath: string): void")).toEqual([]);
  expect(check("function f(\n/** Input file */\npath: string) {}")).toEqual([]);
  expect(check("type A =\n/** First */\n| 'a'\n/** Second */\n| 'b'")).toEqual([]);
  expect(check("interface Options {\n/** Display name */\nname: string\n}")).toEqual([]);
  for (const raw of [
    "/**/", "/**   */", "/************/", "/*** Banner ***/", "/** * * */", "/** TODO: fix */",
    "/** APP-12 */", "/** (APP-12) */", "/** todo fix this */", "/** APP-12: TODO fix */", "/** @TODO fix */", "/** - TODO: fix */", "/** @ts-ignore */", "/** @ts-ignoreThis */", "/** @ts-expect-errorToo */", "/** @ts-expect-error invalid */", "/**\n * oxlint-disable\n */",
    "/** oxlint-disable-next-line react/purity */", "/* prose */", "// TODO", "// foo()", "// APP-12",
  ]) expect(check(raw + "\nlet x = 1")).toHaveLength(1);
  for (const source of ["f(value as\n/** inline */\nstring | number)", "value satisfies\n/** inline */\nA & B", "const v = <\n/** inline */\nA | B>value"]) {
    expect(check(source)[0]?.reason).toStartWith("comment");
  }
  for (const source of [
    "/** Docs */ const x = 1", "type T = Array<\n/** inline */\nstring | number>",
    "type T = `x${\n/** inline */\nstring | number}`",
    "type T = `x${\n/** inline */\nstring}`", "type T = Array<\n/** inline */\nstring>",
    "const y = a\n/** inline */\n()", "const y = `x${\n/** inline */\na}`",
    "const y = !\n/** inline */\nb", "const y = (\n/** inline */\nb)", "export const y = await\n/** inline */\nb",
    "const y = a +\n/** inline */\nb", "const y = a\n/** inline */\n.b",
    "const y = a &&\n/** inline */\nb", "const y = a ? b :\n/** inline */\nc",
    "f(); /** trailing */\ng()", "f(/** inline */ 1)", "f(\n/** inline */\n1)", "f(\n/** inline */\nx => x)", "new C(\n/** inline */\nx)", "const x = <div>{...\n/** inside */\nitems}</div>", "const x = <div>{\n/** inside */\nx}</div>",
    "const x = <div>{/* prose */}</div>", "f();\n/** dangling */", "const x = <div\n/** attr */\nid='x' />",
  ]) expect(check(source, "x.tsx")).toHaveLength(1);
});

test("only a single HTTPS issue link survives", () => {
  const git = "https://github.com/team/project/";
  const link = git + "issues/42";
  for (const url of [link, "https://gitlab.com/a/b/-/issues/1", "https://gitlab.com/a/b/c/-/issues/123"]) {
    expect(check("// " + url + "\n/*\n " + url + " \n*/")).toEqual([]);
  }
  for (const url of [
    link.replace("https", "http"), link.replace("github.com", "github.com.example"),
    link.replace("github", "user@github"), git + "issues/0", git + "issues/-1", git + "pull/1",
    link.replace("team", "---"), git + "docs", git + "?next=/issues/1", "see " + link, link + " text", link + "?x",
    "https://gitlab.com/---/project/-/issues/1", "https://gitlab.com/a/-/-/issues/1",
    "https://gitlab.com/a/b/-/merge_requests/1/-/issues/2", "https://gitlab.com/a/-/issues/1", "https://gitlab.com/a/b/issues/1",
  ]) expect(check("// " + url)).toHaveLength(1);
});

test("directives match the forms used in source", () => {
  const ox = "// oxlint-disable-next-line ";
  const pair = "{/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}";
  expect(check("const x = <div>" + pair + "<div /></div>", "x.tsx")).toEqual([]);
  expect(check([
    '/// <reference lib="dom.asynciterable" />', "// @ts-expect-error Validate runtime input.",
    "f(1)", ox + "no-control-regex -- intentional controls", ox + "react/purity -- read clock",
  ].join("\n"))).toEqual([]);
  for (const raw of [
    "// @ts-expect-error", "// @ts-expect-error ---", "// @ts-ignore why", "// @ts-nocheck",
    '/// <reference path="file.ts" />', '/// <reference lib="dom.asynciterable" /> prose',
    ox, ox + "react/purity -- ", ox + "no-control-regex other", ox + "react/purity, other",
    ox + "comment-policy", ox + "jsx-a11y/no-static-element-interactions", "/* oxlint-disable */",
  ]) expect(check(raw + "\nf()")).toHaveLength(1);
  expect(check("// oxlint-disable\n// hidden")).toHaveLength(2);
});

test("environment belongs in a Vitest header and markers require a reference", () => {
  const header = "// @vitest-" + "environment happy-dom";
  expect(check("/** File docs */\n" + header + "\nf()", "x.vitest.tsx")).toEqual([]);
  expect(check(header)).toHaveLength(1);
  for (const source of ["/** @vitest-" + "environment node */\nf()", "f()\n" + header, header + " extra", "// @vitest-" + "environment node"]) {
    expect(check(source, "x.vitest.ts")).toHaveLength(1);
  }
  const code = 'const id = "O' + 'B-1"; ';
  expect(check(code + "// refs-allowed")).toEqual([]);
  for (const marker of ["/* refs-allowed */", "//refs-allowed", "// refs-allowed extra"]) {
    expect(check(code + marker)).toHaveLength(1);
  }
  expect(check("f() // refs-allowed")).toHaveLength(1);
});

test("UTF-16 ranges and CRLF diagnostics exclude comment-like data", () => {
  const source = "#!/usr/bin/env bun\r\nconst t = " + "`/* template */`; const re = /\\/\\//;\r\n'😀//'; /* a */ // b";
  const results = check(source);
  expect(results.map(({ start, end, line, column }) => [source.slice(start, end), line, column])).toEqual([
    ["/* a */", 3, 9], ["// b", 3, 17],
  ]);
});

test("command scans tracked paths including ignored and hidden files without editing them", () => {
  const cwd = mkdtempSync(join(tmpdir(), "comments-"));
  const run = (...args: string[]) => Bun.spawnSync(args, { cwd });
  const cli = (...args: string[]) => run(process.execPath, join(import.meta.dir, "comment-policy.ts"), ...args);
  try {
    expect(cli().stderr.toString()).toBe(".:1:1: git ls-files failed\n");
    expect(run("git", "init", "-q").success).toBe(true);
    mkdirSync(join(cwd, ".hidden"));
    writeFileSync(join(cwd, ".gitignore"), ".hidden/\n");
    const paths = ["js", "jsx", "ts", "tsx", "mjs", "cjs", "mts", "cts"].map(ext => ".hidden/a b." + ext);
    for (const path of paths) {
      const code = path.endsWith("x") ? "const v = <div />" : path.endsWith("ts") ? "let v: string" : "let v";
      writeFileSync(join(cwd, path), code + "\r\n  // confidential");
    }
    writeFileSync(join(cwd, "other.ts"), "// untracked");
    expect(run("git", "add", "-f", ...paths).success).toBe(true);
    const result = cli();
    expect(result.exitCode).toBe(1);
    const lines = result.stderr.toString().trim().split("\n");
    expect(lines).toHaveLength(paths.length);
    for (const path of paths) expect(lines).toContain(path + ":2:3: comment is not documentation, an issue URL or an allowed directive");
    expect(cli(paths[0]!).stderr.toString().trim()).toBe(lines.find(line => line.startsWith(paths[0]!))!);
    const file = join(cwd, paths[0]!);
    expect(readFileSync(file, "utf8")).toBe("let v\r\n  // confidential");
    writeFileSync(file, "const x = ;");
    const errors = cli(paths[0]!, "missing.ts");
    expect(errors.exitCode).toBe(1);
    expect(errors.stderr.toString()).toBe(paths[0] + ":1:11: syntax error\nmissing.ts:1:1: cannot read file\n");
    writeFileSync(file, "const s = '// string'");
    expect(cli(paths[0]!).success).toBe(true);
    expect(cli(import.meta.path, join(import.meta.dir, "comment-policy.ts")).success).toBe(true);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
