export function validateWorkspace(value: "live" | "test") {
  if (value !== "live" && value !== "test") throw new Error("Invalid workspace");
  return value;
}
