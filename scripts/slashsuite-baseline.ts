import type { Bank, Case } from "./slashsuite.ts";

const modes = ["abstain", "first", "longest", "owner", "cue"] as const;
function words(s: string) {
  return new Set(s.toLowerCase().match(/[a-z]{5,}/g));
}
function guess(c: Case, mode: (typeof modes)[number]) {
  if (mode === "abstain") return "";
  if (mode === "first") return "A";
  if (mode === "owner") return Object.keys(c.routes).find((k) => c.routes[k] === "owner") ?? "";
  const section = c.prompt.split("\nFacts: ").at(-1)!;
  const split = section.indexOf("\nA. ");
  const facts = words(section.slice(0, split));
  const scores = section
    .slice(split + 4)
    .split(/\n[B-F]\. /)
    .map((s) =>
      mode === "longest" ? Array.from(s).length : [...words(s)].filter((w) => facts.has(w)).length,
    );
  return "ABCDEF"[scores.indexOf(Math.max(...scores))]!;
}
export function baselines(bank: Bank) {
  return modes.map((mode) => {
    const groups = new Map<string, [string, string]>();
    const missed = new Set<string>();
    let correct = 0;
    for (const c of Object.values(bank)) {
      if (c.lane !== "model") continue;
      const key = c.role + "/" + c.duty;
      groups.set(key, [c.role, c.duty]);
      if (c.accept.includes(guess(c, mode))) correct++;
      else missed.add(key);
    }
    return { mode, correct, solved: [...groups].filter(([key]) => !missed.has(key)).map(([, pair]) => pair) };
  });
}
