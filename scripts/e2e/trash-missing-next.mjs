// node scripts/e2e/trash-missing-next.mjs
// Owner report 2026-12-10: "it doesn't automatically book everybody every
// quarter". visitsMissingNext finds repeating trash can customers whose last
// visit is done but who have nothing booked; nextVisitDate picks the first
// repeat from today on. Synthetic data only.
import { load, check, done } from "./trash-audit-lib.mjs";

process.env.TZ = "America/New_York";
const lib = await load(`export * from "./src/lib/trashVisits.ts";`);
const Q = { isRecurring: true, recurringMode: "weeks", recurringInterval: 13, recurringFreq: "quarterly", serviceCategory: "trash_can" };
const v = (id, cust, date, status, extra = {}) => ({ id, customerId: cust, scheduledDate: date, status, ...Q, ...extra });
const rows = [
  v("a1", "A", "2026-12-03", "completed", { completedAt: "2026-12-03T15:00:00Z" }),                 // done, nothing booked → book
  v("b1", "B", "2026-12-04", "completed", { completedAt: "x" }), v("b2", "B", "2027-03-05", "scheduled"), // already booked
  v("c1", "C", "2026-12-03", "completed", { completedAt: "x", isRecurring: false }),                // taken off schedule
  v("d1", "D", "2026-12-01", "completed", { completedAt: "x" }), v("d2", "D", "2027-03-02", "cancelled"), // later visit cancelled
  v("e1", "E", "2026-12-05", "in_progress", { completedAt: "x" }),                                  // finished-but-open: repair handles it
  v("f1", "F", "2026-12-02", "completed", { completedAt: "x", serviceCategory: "house_wash" }),     // not trash
  v("g1", "G", "2026-12-03", "in_progress"),                                                       // stuck stop: home-page box handles it
];
const got = lib.visitsMissingNext(rows).map(j => j.id).sort();
check("M1", "only the done, repeating, unbooked trash customer is picked", JSON.stringify(got) === '["a1"]', got);
check("M2", "its next visit is the next quarter, same weekday", lib.nextVisitDate(rows[0], "2026-12-10") === "2027-03-04", lib.nextVisitDate(rows[0], "2026-12-10"));
check("M3", "a long-overdue weekly customer gets today-or-later, not a past date", lib.nextVisitDate(v("w", "W", "2026-10-01", "completed", { recurringInterval: 1, recurringFreq: "weekly" }), "2026-12-10") >= "2026-12-10");
check("M4", "empty or bad input is safe", lib.visitsMissingNext(null).length === 0 && lib.visitsMissingNext([{}]).length === 0);
done();
