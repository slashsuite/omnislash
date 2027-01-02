










export const WORK_TAGS = [
  "frontend",
  "backend",
  "new-work",
  "rework",
  "maintenance",
  "security-fix",
  "bug-fix",
  "based-off-design",
  "based-off-acs",
] as const;

export type WorkTag = (typeof WORK_TAGS)[number];
/** Is `name` a canonical work-classification tag? (Advisory only — unknown tags are still accepted.) */
export function isWorkTag(name: string): name is WorkTag {
  return (WORK_TAGS as readonly string[]).includes(name.trim().toLowerCase());
}
