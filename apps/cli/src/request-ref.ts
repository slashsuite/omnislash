export function isRequestRef(value: string | undefined): value is string {
  return typeof value === "string" && /^(PRJ|TEST)-\d+(?:\/R[1-9]\d*)?$/.test(value);
}
