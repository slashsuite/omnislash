// https://www.gov.za/about-sa/public-holidays (including the Monday after any Sunday holiday)
// Election day: https://www.gov.za/documents/notices/public-holidays-act-declaration-fourth-day-november-2026-public-holiday
const tables = {
  2026: [
    "01-01", "03-21", "04-03", "04-06", "04-27", "05-01", "06-16", "08-09",
    "09-24", "11-04", "12-16", "12-25", "12-26",
  ],
  2027: [
    "01-01", "03-21", "03-26", "03-29", "04-27", "05-01", "06-16", "08-09",
    "09-24", "12-16", "12-25", "12-26",
  ],
};

const holidays = new Set<string>();
for (const [year, dates] of Object.entries(tables)) {
  for (const date of dates) {
    const day = year + "-" + date;
    holidays.add(day);
    const observed = new Date(day);
    if (observed.getUTCDay() === 0) {
      observed.setUTCDate(observed.getUTCDate() + 1);
      holidays.add(observed.toISOString().slice(0, 10));
    }
  }
}

const sastYear = new Intl.DateTimeFormat("en", { timeZone: "Africa/Johannesburg", year: "numeric" });

export function saCalendar(now: () => Date) {
  const year = sastYear.format(now());
  const confirmed = Object.hasOwn(tables, year);
  return { now, holidays, confirmed, error: confirmed ? null : "No public holiday calendar for " + year };
}
