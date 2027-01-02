

/** Pill tone per rule: the most urgent rules warmer. */
export function toneOf(rule: number): "danger" | "warn" | "positive" | "neutral" {
  if (rule === 1 || rule === 4) return "danger";




  if (rule === 7 || rule === 9 || rule === 11) return "danger";
  if (rule === 13) return "danger";
  if (rule === 2 || rule === 3 || rule === 6 || rule === 8) return "warn";
  return "neutral";
}
