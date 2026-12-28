export function splitOwners(text: string | null | undefined): string[] {
  return [...new Set((text ?? "").split(",").map(name => name.trim()).filter(Boolean))];
}
