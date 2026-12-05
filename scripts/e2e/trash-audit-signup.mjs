// node scripts/e2e/trash-audit-signup.mjs [--old]
// Trash can audit: where a new customer from the public signup form (and the
// Trash Cans page's "Add customer", which goes through the same endpoint)
// lands on the schedule. functions/api/public-data.ts submit_trashcan_signup
// runs against a fake Supabase REST API (global fetch) on a fixed clock
// (Saturday 2026-12-05, 10:00 Eastern). Nothing is texted (no Twilio keys in
// the fake settings). Synthetic data only.
//
// The schedule: Wednesday route (ZIP 17406), Thursday route (ZIP 17402, one
// of its customers moved to Tuesday 03-02 for one time only), Saturday route
// (Dover, ZIP 17315), all in the cycle week of Mon 2027-03-01, every 13 weeks.
// Left over from last week: four visits the crew started on Thu 12-03 / Fri
// 12-04 and never closed.
import { load, check, done, OLD, setClock } from "./trash-audit-lib.mjs";

process.env.TZ = "America/New_York";
setClock("2026-12-05T15:00:00Z");

const api = await load(`export { onRequestPost } from "./functions/api/public-data.ts";`, "node");
const lib = await load(`export { computeNextRecurringDate } from "./src/lib/recurrence.ts";`);

const OWNER = "owner-demo";
const Q = { owner_id: OWNER, serviceCategory: "trash_can", isRecurring: true, recurringMode: "weeks", recurringInterval: 13, recurringFreq: "quarterly", dayAssignmentConfirmed: true, status: "scheduled" };
const row = (id, scheduledDate, address, extra = {}) => ({ id, customerId: "cust-" + id, scheduledDate, address, ...Q, ...extra });
const STARTED = { status: "in_progress", arrivedAt: "2026-12-03T14:10:00Z" };
const EXISTING = [
  ...[1, 2, 3, 4].map(i => row("w" + i, "2027-03-03", `${i}0 Sample Ave, York, PA 17406`)),
  row("t1", "2027-03-04", "11 Sample Ln, York, PA 17402"), row("t2", "2027-03-04", "12 Sample Ln, York, PA 17402"),
  row("t3", "2027-03-02", "13 Sample Ln, York, PA 17402", { tags: ["usual-cycle:2027-03-04"] }), // moved to Tuesday one time
  row("d1", "2027-03-06", "1 Sample Ct, Dover, PA 17315"), row("d2", "2027-03-06", "2 Sample Ct, Dover, PA 17315"),
  // Started last week, never closed (each customer's only open row, as in the live data).
  ...[1, 2, 3].map(i => row("s" + i, "2026-12-03", `${i}4 Sample Ln, York, PA 17402`, STARTED)),
  row("s4", "2026-12-04", "40 Sample Rd, York, PA 17404", { ...STARTED, arrivedAt: "2026-12-04T15:00:00Z" }),
];

// ── Fake Supabase REST (PostgREST) ────────────────────────────────────────
let saved = [];
const filterRows = (rows, params) => rows.filter(r => [...params].every(([k, v]) => {
  if (["select", "order", "limit"].includes(k)) return true;
  const x = r[k] == null ? null : String(r[k]);
  let m;
  if ((m = v.match(/^eq\.(.*)$/))) return x === m[1];
  if ((m = v.match(/^not\.in\.\((.*)\)$/))) return !m[1].split(",").includes(x);
  if ((m = v.match(/^in\.\((.*)\)$/))) return m[1].split(",").includes(x);
  return true;
}));
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const method = (init.method || "GET").toUpperCase();
  const res = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  if (!u.pathname.startsWith("/rest/v1/")) return res({ error: "unexpected call " + u.host + u.pathname }, 500);
  const table = u.pathname.slice("/rest/v1/".length);
  if (method === "POST") {
    const body = JSON.parse(String(init.body || "{}"));
    if (table === "customers") return res([{ ...body, id: body.id || "cust-new" }], 201);
    if (table === "jobs") { saved.push(body); return res([body], 201); }
    return res([], 201);
  }
  if (table === "app_settings") return res([{ data: { timeZone: "America/New_York", trashCanHolidayDates: [] } }]);
  if (table === "jobs") {
    const sel = u.searchParams.get("select") || "*";
    const pick = r => sel === "*" ? r : Object.fromEntries(sel.split(",").filter(k => k in r).map(k => [k, r[k]]));
    return res(filterRows(EXISTING, u.searchParams).map(pick));
  }
  return res([]);
};

async function signup(address) {
  saved = [];
  const job = { id: "job-new-" + Math.random().toString(36).slice(2, 8), customerId: "cust-new", address, serviceCategory: "trash_can", status: "scheduled",
    scheduledDate: "2026-12-05", isRecurring: true, recurringMode: "preset", recurringFreq: "quarterly", tags: [], commLog: [] };
  const request = new Request("https://demo.local/api/public-data", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "submit_trashcan_signup", ownerId: OWNER, customer: { id: "cust-new", firstName: "New", lastName: "Signup", address, phone: "" }, job }) });
  const r = await api.onRequestPost({ request, env: { SUPABASE_SERVICE_ROLE_KEY: "demo-key" } });
  const body = await r.json();
  const j = saved[0] || {};
  return { body, job: j, next: j.scheduledDate ? lib.computeNextRecurringDate(j, j.scheduledDate) : "" };
}
const weekday = d => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(d + "T12:00:00Z").getUTCDay()];

// ZIP 17402: the Thursday route's area.
const a = await signup("50 Sample Ln, York, PA 17402");
check("S1", "a new customer in ZIP 17402 goes on the Thursday route (where that ZIP's customers are): first visit Thu 2026-12-10",
  a.job.scheduledDate === "2026-12-10" && a.job.dayAssignmentConfirmed === true, { day: a.body.assignedDay, date: a.job.scheduledDate });
check("S2", "the visit after that is Thu 2027-03-04, in the same week as every other customer's next visit (cycle week of Mon 03-01), not a week later",
  a.next === "2027-03-04", { first: a.job.scheduledDate, next: a.next, tags: a.job.tags });
check("S3", "it repeats every 13 weeks on its route day", a.job.recurringMode === "weeks" && Number(a.job.recurringInterval) === 13 && weekday(a.next) === weekday(a.job.scheduledDate || "2026-12-10"), a.job);

// Outside every route's area: the least busy route day, never a day with no route.
const b = await signup("9 Sample Rd, Hanover, PA 17331");
check("S4", "a new customer outside every route's area goes on the least busy route day (Saturday, 2 customers), not Tuesday (no route there: one stop moved for one time only) and not a day counted from visits left over from last week",
  b.job.scheduledDate === "2026-12-12" && weekday(b.job.scheduledDate) === "Sat", { day: b.body.assignedDay, date: b.job.scheduledDate });
check("S5", "and their later visits are in the cycle week too (Sat 2027-03-06)", b.next === "2027-03-06", { first: b.job.scheduledDate, next: b.next });

// No ZIP code in the address: the town decides.
const c = await signup("7 Sample Ct, Dover PA");
check("S6", "an address without a ZIP code goes to the route day with customers in the same town (Dover: Saturday)",
  weekday(c.job.scheduledDate || "2026-12-05") === "Sat", { day: c.body.assignedDay, date: c.job.scheduledDate });

check("S7", "the answer gives the Trash Cans page the repeat and cycle tag that were saved (so its copy matches the saved job)",
  !!a.body.placed && a.body.placed.recurringInterval === 13 && Array.isArray(a.body.placed.tags) && a.body.placed.tags.some(t => String(t).startsWith("usual-cycle:")), a.body);

if (OLD) console.log("\n(old code: the failing checks are the audit's findings)");
done();
