#!/usr/bin/env bun
// Usage:
//   bun scripts/check-refs.ts [--base <ref>]   what this branch adds over <ref> (default origin/main)
//   bun scripts/check-refs.ts --message <file> a commit message file (the commit-msg hook)
//   bun scripts/check-refs.ts --title <text>   a pull request title (CI)
//
// OmniSlash is public, so what a branch adds carries no tracker ref: a project prefix, a dash and digits
// in upper case, or "ob" and three or more digits. In an added file name the prefix is matched in any case,
// with or without the dash (a test file named after its ticket). The check reads only what the branch adds:
// added lines of the diff against the merge base, added file paths, and the messages of the branch's own
// commits. Refs already on the base stay where they are. A generic example prefix (APP-12, XX-1) passes, so
// a fixture that needs a ref uses one of those. A line that must carry a real ref ends with a comment that
// says refs-allowed (in //, # or <!-- --> form); it is skipped and counted. Exits 1 naming each ref found.

const PREFIXES = ["OS", "PS", "OB", "FL", "SS", "TK", "UI", "ST", "FS", "HK", "JH", "AC", "FC", "OMS", "TH", "BL"];
const TEXT_REF = new RegExp(`\\b(?:${PREFIXES.join("|")})-[0-9]+\\b|\\bob [0-9]{3,}\\b`, "g");
const NAME_REF = new RegExp(`(?<![a-z0-9])(?:${PREFIXES.join("|")})[-_]?[0-9]+(?![a-z0-9])`, "gi");
const ALLOW = /(?:\/\/|#|<!--|\/\*)\s*refs-allowed\s*(?:-->|\*\/)?\s*$/;

export type Hit = { where: string; ref: string };
export type Result = { hits: Hit[]; allowed: number };

export function textRefs(text: string): string[] {
  return [...text.matchAll(TEXT_REF)].map((m) => m[0]);
}

export function nameRefs(name: string): string[] {
  return [...name.matchAll(NAME_REF)].map((m) => m[0]);
}

/**
 * A commit message or PR title. With \`fromEditor\` (the commit-msg hook, before git's cleanup) git's comment
 * lines and anything below the scissors line are not read; a stored message keeps them, so they are read there.
 * With \`allowMarker\` false (the title, which becomes the squash subject) a refs-allowed comment does not help.
 */
export function checkMessage(label: string, message: string, opts: { fromEditor?: boolean; allowMarker?: boolean } = {}): Result {
  const { fromEditor = false, allowMarker = true } = opts;
  const hits: Hit[] = [];
  let allowed = 0;
  const lines = message.split("\n");
  for (const [i, line] of lines.entries()) {
    if (fromEditor && /^# -+ >8 -+$/.test(line)) break;
    if (fromEditor && line.startsWith("#")) continue;
    const refs = textRefs(line);
    if (refs.length === 0) continue;
    if (allowMarker && ALLOW.test(line)) {
      allowed++;
      continue;
    }
    for (const ref of refs) hits.push({ where: lines.length > 1 ? `${label} line ${i + 1}` : label, ref });
  }
  return { hits, allowed };
}

/** The added lines of a unified diff (\`git diff --unified=0\`); context and removed lines are not read. */
export function checkDiff(diff: string): Result {
  const hits: Hit[] = [];
  let allowed = 0;
  let file = "";
  let line = 0;
  let header = false;
  for (const text of diff.split("\n")) {
    if (text.startsWith("diff --git ")) {
      header = true;
      continue;
    }
    if (header && text.startsWith("+++ ")) {
      file = text === "+++ /dev/null" ? "" : text.slice(4).replace(/^b\//, "");
      continue;
    }
    if (header && text.startsWith("--- ")) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      header = false;
      line = Number(hunk[1]);
      continue;
    }
    if (text.startsWith("+")) {
      const refs = textRefs(text);
      if (refs.length > 0) {
        if (ALLOW.test(text)) allowed++;
        else for (const ref of refs) hits.push({ where: `${file}:${line}`, ref });
      }
      line++;
    } else if (text.startsWith(" ")) {
      line++;
    }
  }
  return { hits, allowed };
}

/** Added file paths. A directory that already exists on the base is not read again. */
export function checkPaths(paths: string[], baseDirs: Set<string>): Hit[] {
  const hits: Hit[] = [];
  for (const path of paths) {
    const parts = path.split("/");
    for (let i = 0; i < parts.length; i++) {
      const prefix = parts.slice(0, i + 1).join("/");
      if (i < parts.length - 1 && baseDirs.has(prefix)) continue;
      const name = i === parts.length - 1 ? parts[i]!.replace(/\.[^.]*$/, "") : parts[i]!;
      for (const ref of nameRefs(name)) hits.push({ where: `${path} (file name)`, ref });
    }
  }
  return hits;
}

function git(cwd: string, args: string[]): string {
  const r = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString().trim()}`);
  return r.stdout.toString();
}

/** Everything a branch adds over \`base\`: added lines, added paths and its own commit messages. */
export function checkRange(cwd: string, base: string): Result {
  const mergeBase = git(cwd, ["merge-base", base, "HEAD"]).trim();
  const diff = checkDiff(git(cwd, ["diff", "--unified=0", "--no-color", "--no-ext-diff", mergeBase, "HEAD"]));
  const added = git(cwd, ["diff", "--name-only", "--diff-filter=A", "--no-renames", mergeBase, "HEAD"])
    .split("\n")
    .filter(Boolean);
  const baseDirs = new Set(git(cwd, ["ls-tree", "-r", "-d", "--name-only", mergeBase]).split("\n").filter(Boolean));
  const hits = [...diff.hits, ...checkPaths(added, baseDirs)];
  let allowed = diff.allowed;
  const log = git(cwd, ["log", "--no-merges", "--format=%h%x00%B%x01", `${base}..HEAD`]);
  for (const entry of log.split("\x01")) {
    const [sha, body] = entry.replace(/^\n/, "").split("\x00");
    if (!sha || body === undefined) continue;
    const r = checkMessage(`commit ${sha}`, body.trimEnd());
    hits.push(...r.hits);
    allowed += r.allowed;
  }
  return { hits, allowed };
}

function report(result: Result, what: string): number {
  if (result.allowed > 0) console.log(`skipped ${result.allowed} line(s) marked refs-allowed`);
  if (result.hits.length === 0) {
    console.log(`ok: no tracker refs in ${what}`);
    return 0;
  }
  for (const hit of result.hits) console.error(`FAIL ${hit.where}: tracker ref ${hit.ref}`);
  console.error(
    "This repo is public: name the change by what it does. Use a generic example (APP-12) in a fixture, or end a line that must carry a real ref with a refs-allowed comment.",
  );
  return 1;
}

if (import.meta.main) {
  const [flag, value] = Bun.argv.slice(2);
  let code: number;
  if (flag === "--message" && value) {
    code = report(checkMessage("commit message", await Bun.file(value).text(), { fromEditor: true }), "the commit message");
  } else if (flag === "--title" && value !== undefined) {
    code = report(checkMessage("pull request title", value, { allowMarker: false }), "the pull request title");
  } else if (flag === undefined || (flag === "--base" && value)) {
    const base = value ?? "origin/main";
    code = report(checkRange(process.cwd(), base), `what this branch adds over ${base}`);
  } else {
    console.error("usage: bun scripts/check-refs.ts [--base <ref> | --message <file> | --title <text>]");
    code = 2;
  }
  process.exit(code);
}
