type RefuseKind = "ID number" | "payment card" | "IBAN" | "bank account";
type HoldKind = "phone" | "passport" | "long number";
export type ContentFinding =
  { verdict: "pass" } | { verdict: "refuse"; kind: RefuseKind } | { verdict: "hold"; kind: HoldKind };

export function refusalMessage(kind: RefuseKind) {
  const article = kind === "ID number" || kind === "IBAN" ? "an" : "a";
  return `Looks like ${article} ${kind}. Remove it and save again.`;
}

function luhn(digits: string) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const n = Number(digits[i]) * ((digits.length - i) % 2 ? 1 : 2);
    sum += n > 9 ? n - 9 : n;
  }
  return sum % 10 === 0;
}

function validId(digits: string) {
  const year = 2000 + Number(digits.slice(0, 2));
  const month = Number(digits.slice(2, 4));
  const day = Number(digits.slice(4, 6));
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCMonth() === month - 1 && date.getUTCDate() === day && /[012]/.test(digits.charAt(10)) && luhn(digits)
  );
}

function ibanAt(text: string, start: number) {
  // Try each possible end so trailing prose can't hide a valid spaced IBAN.
  let value = "";
  let standardGroups = true;
  for (let i = start; i < text.length && value.length < 34; i++) {
    const c = text.charAt(i);
    if (c === " ") {
      if (value.length % 4 !== 0) standardGroups = false;
      continue;
    }
    if (!/[a-z0-9]/i.test(c)) break;
    value += c.toUpperCase();
    if (value.length < 15 || /[a-z0-9]/i.test(text.charAt(i + 1))) continue;
    // Avoid joining a planning key and prose into a checksum match. Keep
    // nonstandard spacing for account details containing digits.
    if (!standardGroups && !/\d/.test(value.slice(4))) continue;
    let remainder = 0;
    for (const digit of value.slice(4) + value.slice(0, 4)) {
      const n = Number.parseInt(digit, 36);
      remainder = (remainder * (n < 10 ? 10 : 100) + n) % 97;
    }
    if (remainder === 1) return true;
  }
  return false;
}

export function checkContent(text: string): ContentFinding {
  const input = text.replace(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}(?::\d{2})?)\b/g, (m) => " ".repeat(m.length));
  let hold: HoldKind | undefined;
  const iban = Array.from(input.matchAll(/\b[A-Za-z]{2}\d{2}/g)).find((m) => ibanAt(input, m.index));
  for (const match of input.matchAll(/\d(?:[ -]?\d)*/g)) {
    if (iban && iban.index < match.index) return { verdict: "refuse", kind: "IBAN" };
    const digits = match[0].replace(/\D/g, "");
    if (digits.length === 13 && validId(digits)) return { verdict: "refuse", kind: "ID number" };
    if (digits.length >= 14 && digits.length <= 19 && luhn(digits)) return { verdict: "refuse", kind: "payment card" };
    if (
      digits.length >= 7 &&
      digits.length <= 11 &&
      /\b(?:account|acc|acct|a\/c|(?:bank)?rekening(?:nommer|nr)?)\b[\s\S]{0,30}$/i.test(
        input.slice(Math.max(0, match.index - 49), match.index),
      )
    )
      return { verdict: "refuse", kind: "bank account" };
    if (digits.length >= 9) hold ??= "long number";
  }
  if (iban) return { verdict: "refuse", kind: "IBAN" };
  if (/(?:\+27|\b0)(?:[ -]?\d){9}\b/.test(input)) hold = "phone";
  if (/\b[A-Z]\d{8}\b/.test(input)) hold = "passport";
  return hold ? { verdict: "hold", kind: hold } : { verdict: "pass" };
}
