import { basename } from "node:path";

// Relative to each project's bunfig.toml. Keep Bun's discovery for the complement,
// so a new test (including a spec outside test/) runs without a manifest edit.
export const readers: Record<string, Record<string, string[]>> = {
  cli: { skills: ["skill-catalog"], tools: ["review-run-os210"] },
  "cli-core": {
    skills: ["client-parity", "client-roles"],
    tools: [
      "mac-flake-box", "pr-wait-phase-os285", "pr-wait-pixelslash-2544",
      "review-leg-antigravity-os130", "review-leg-failed-line-os182", "review-readers-read-os238",
    ],
  },
  "cli-coord": { skills: ["admission-guidance", "spike-guidance"] },
};

export function testArgs(project: string, group: string, reports?: string): string[] {
  const groups = readers[project];
  if (!groups) throw new Error("Unknown test project");
  const names = group === "main" ? Object.values(groups).flat() : groups[group];
  if (!names?.length) throw new Error("Unknown test group");
  const files = names.map(name => `test/${name}.test.ts`);
  const args = group !== "main"
    ? files.map(file => "./" + file)
    : [...(project === "cli-core" ? ["./"] : []), ...files.map(file => "--path-ignore-patterns=" + file)];
  if (reports) {
    const name = group === "main" ? project : project + "-" + group;
    args.push("--reporter=junit", `--reporter-outfile=${reports}/${name}.xml`);
  }
  return args;
}

if (import.meta.main) {
  const args = testArgs(basename(process.cwd()), Bun.argv[2] ?? "", process.env.OB_TEST_REPORT_DIR);
  const child = Bun.spawn([process.execPath, "test", ...args], { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  process.exit(await child.exited);
}
