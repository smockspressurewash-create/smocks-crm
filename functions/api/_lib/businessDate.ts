// Today's date (YYYY-MM-DD) in the business's time zone (default Eastern).
// The server runs on UTC, so after 7-8pm Eastern a plain
// new Date().toISOString() date is already tomorrow: payments, refunds and
// new leads were stamped a day late.
export const businessToday = (timeZone?: string, at: Date = new Date()): string => {
  const fmt = (tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  try { return fmt(timeZone || "America/New_York"); } catch { return fmt("America/New_York"); }
};
