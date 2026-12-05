// node scripts/e2e/trash-audit-server.mjs [--old]
// Trash can audit: the scheduler's trash can work (functions/api/_lib/
// trashDayTexts.ts) against a fake Supabase (an in-memory jobs table that
// understands the PostgREST filters it is sent) and a fake Twilio, on a fixed
// clock in America/New_York. Synthetic customers and phone numbers only.
//   - rollForwardTrashStops: only truly missed stops move, to their next
//     repeat from today (never a cycle further), never next to a booked visit
//   - ensureNextTrashVisits: every customer whose visit happened (finished
//     with or without a finish time, flipped back, or started and left open)
//     gets exactly one next visit on the right date, with the visit's price,
//     tax, cans and notes and without its one-time tags; taken-off customers
//     never do; an old cancelled visit doesn't block anyone
//   - runTrashDayTexts: the 7am-6pm / 5pm-9pm windows in the owner's time
//     zone, one text per customer per day, none for finished, cancelled,
//     started or skipped stops or a leftover's repeat, the new date for a
//     moved visit, claims given back when a send fails
import { load, check, done, setClock, OLD } from "./trash-audit-lib.mjs";

const lib = await load(`export * from "./functions/api/_lib/trashDayTexts.ts";`, "neutral");

const OWNER = "owner-demo";
const H = { apikey: "demo", Authorization: "Bearer demo" };
let jobs, customers, records, texts, failPhones, settings;
const reset = () => { jobs = []; customers = []; records = new Map(); texts = []; failPhones = new Map(); settings = { timeZone: "America/New_York", companyName: "Demo Cans Co" }; };
const cust = (id, phone) => { customers.push({ id, owner_id: OWNER, firstName: "Demo", lastName: id, phone, smsOptOut: false, isTestClient: false }); return id; };
const Q = { serviceCategory: "trash_can", isRecurring: true, recurringMode: "weeks", recurringInterval: 13, recurringFreq: "quarterly", dayAssignmentConfirmed: true, owner_id: OWNER };
const row = (id, customerId, date, extra = {}) => { const r = { id, customerId, scheduledDate: date, status: "scheduled", amount: 26.5, tax: 1.5, taxRate: 6, cansCount: 2, notes: "Side of the garage", tags: [], commLog: [], crew: [], ...Q, ...extra }; jobs.push(r); return r; };
const twilio = async () => ({ sid: "ACdemo", token: "demo", from: "+17175550000" });

// ── Fake PostgREST ─────────────────────────────────────────────────────────
const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const SKIP = new Set(["select", "order", "limit", "on_conflict"]);
const list = v => decodeURIComponent(v.replace(/^(not\.)?in\.\(/, "").replace(/\)$/, "")).split(",").map(decodeURIComponent);
const match = (r, u) => {
  for (const [k, raw] of u.searchParams) {
    if (SKIP.has(k)) continue;
    const v = decodeURIComponent(raw), x = r[k];
    const s = x === undefined || x === null ? null : String(x);
    if (v.startsWith("eq.")) { if (s !== v.slice(3)) return false; }
    else if (v === "is.null") { if (s !== null) return false; }
    else if (v === "is.true") { if (x !== true) return false; }
    else if (v.startsWith("in.(")) { if (!list(v).includes(s)) return false; }
    else if (v.startsWith("not.in.(")) { if (list(v).includes(s)) return false; }
    else if (v.startsWith("lt.")) { if (s === null || !(s < v.slice(3))) return false; }
    else if (v.startsWith("lte.")) { if (s === null || !(s <= v.slice(4))) return false; }
    else if (v.startsWith("gt.")) { if (s === null || !(s > v.slice(3))) return false; }
    else if (v.startsWith("gte.")) { if (s === null || !(s >= v.slice(4))) return false; }
    else if (v.startsWith("like.")) { const suf = v.slice(5).replace(/^\*/, ""); if (s === null || !s.endsWith(suf)) return false; }
    else throw new Error("fake PostgREST: unknown filter " + k + "=" + v);
  }
  return true;
};
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const m = (init.method || "GET").toUpperCase();
  const body = typeof init.body === "string" && /^[[{]/.test(init.body) ? JSON.parse(init.body) : null;
  if (u.hostname === "api.twilio.com") {
    const to = new URLSearchParams(init.body).get("To"), text = new URLSearchParams(init.body).get("Body");
    if (failPhones.has(to)) return j(failPhones.get(to), 400);
    texts.push({ to, text });
    return j({ sid: "SM" + texts.length }, 201);
  }
  const table = u.pathname.replace("/rest/v1/", "");
  if (table.startsWith("rpc/")) return j(1);
  if (table === "app_settings") return j([{ data: settings }]);
  if (table === "owner_secrets") return j([]);
  if (table === "customers") return j(customers.filter(c => match(c, u)));
  if (table === "jobs") {
    if (m === "GET") return j(jobs.filter(r => match(r, u)));
    if (m === "PATCH") { const hit = jobs.filter(r => match(r, u)); hit.forEach(r => Object.assign(r, body)); return j(hit); }
    if (m === "POST") { for (const r of Array.isArray(body) ? body : [body]) jobs.push({ ...r }); return new Response(null, { status: 201 }); }
  }
  if (table === "owner_records") {
    const key = r => `${r.owner_id}|${r.kind}|${r.id}`;
    if (m === "GET") return j([...records.values()].filter(r => match(r, u)));
    if (m === "POST") {
      const prefer = (init.headers && init.headers.Prefer) || "";
      const ins = [];
      for (const r of Array.isArray(body) ? body : [body]) { if (records.has(key(r)) && prefer.includes("ignore-duplicates")) continue; records.set(key(r), { ...r }); ins.push(r); }
      return prefer.includes("return=representation") ? j(ins, 201) : new Response(null, { status: 201 });
    }
    if (m === "DELETE") { for (const [k, r] of records) if (match(r, u)) records.delete(k); return new Response(null, { status: 204 }); }
  }
  return j([]);
};
const textsTo = id => texts.filter(t => t.to === customers.find(c => c.id === id)?.phone.replace(/^(\d{10})$/, "+1$1"));
const runTexts = () => lib.runTrashDayTexts(H, "demo-key", twilio, 20000);
const openRows = id => jobs.filter(r => r.customerId === id && r.status !== "cancelled" && r.status !== "completed" && !r.completedAt);

// ═══ Roll forward + next visits, Saturday 2026-12-05 10:00 Eastern ════════
reset();
setClock("2026-12-05T15:00:00Z");
// Wednesday 12-02: finished properly, next visits booked on 03-03.
for (let i = 1; i <= 3; i++) { const c = cust(`wed-${i}`, `71755501${i}0`); row(`wed-${i}-done`, c, "2026-12-02", { status: "completed", completedAt: "2026-12-02T16:00:00Z" }); row(`wed-${i}-next`, c, "2027-03-03"); }
// Thursday 12-03: the ways a stop can be left.
cust("thu-a", "7175550201"); row("thu-a-1", "thu-a", "2026-12-03", { status: "in_progress", arrivedAt: Date.parse("2026-12-03T15:00:00Z"), completedAt: "2026-12-03T15:20:00Z", tags: ["Card failed"] }); // finished, status flipped back
cust("thu-b", "7175550202"); row("thu-b-1", "thu-b", "2026-12-03", { status: "scheduled", completedAt: "2026-12-03T15:40:00Z" });            // finished, status flipped back to scheduled
cust("thu-c", "7175550203"); row("thu-c-1", "thu-c", "2026-12-03", { status: "in_progress", arrivedAt: Date.parse("2026-12-03T16:00:00Z") }); // arrived, cans not out, left open
cust("thu-d", "7175550204"); row("thu-d-1", "thu-d", "2026-12-03", { status: "completed" });                                             // finished without a finish time (Crew page / sweep)
cust("thu-e", "7175550205"); row("thu-e-1", "thu-e", "2026-12-03");                                                                     // missed: nobody went
cust("thu-f", "7175550206"); row("thu-f-1", "thu-f", "2026-12-03"); row("thu-f-next", "thu-f", "2027-03-04");                            // leftover next to the booked visit
cust("thu-g", "7175550207"); row("thu-g-1", "thu-g", "2026-12-03", { status: "completed", completedAt: "2026-12-03T17:00:00Z" });
row("thu-g-old", "thu-g", "2026-09-03", { status: "cancelled", cancelReason: "No-show" });                                               // an old cancelled visit
cust("thu-h", "7175550208"); row("thu-h-1", "thu-h", "2026-12-03", { status: "completed", completedAt: "2026-12-03T17:30:00Z" });
row("thu-h-next", "thu-h", "2027-03-04", { status: "cancelled", isRecurring: false, cancelReason: "Removed from trash can schedule" });   // taken off the schedule
cust("nov-w", "7175550209"); row("nov-w-1", "nov-w", "2026-11-19", { status: "completed", completedAt: "2026-11-19T15:00:00Z" });       // finished 16 days ago, next visit never saved
cust("wk-1", "7175550210"); row("wk-1-1", "wk-1", "2026-11-19", { recurringMode: "weekdays", recurringWeekdays: [4], recurringInterval: 1, recurringFreq: "weekly" }); // weekly, missed Thu 11-19
cust("sat-1", "7175550211"); row("sat-1-1", "sat-1", "2026-12-05", { status: "in_progress", arrivedAt: Date.parse("2026-12-05T14:30:00Z") }); // crew there right now
cust("thu-i", "7175550212"); row("thu-i-1", "thu-i", "2026-12-03", { inconvenienceFeeCharged: 15.9, inconvenienceFeeChargedAt: "2026-12-03T16:10:00Z", commLog: [{ id: "n1", type: "note", date: "2026-12-03", note: "🗑 Cans not out — customer texted, $15.90 Cans Not Out Fee charged" }] }); // Cans not out without "I'm here" (still scheduled)

const rolled = await lib.rollForwardTrashStops(H);
const byId = id => jobs.find(r => r.id === id);
check("R1", "a truly missed stop (nobody went) moves to its next visit Thu 2027-03-04, with a note", byId("thu-e-1").scheduledDate === "2027-03-04" && /wasn't marked done/.test(JSON.stringify(byId("thu-e-1").commLog)), byId("thu-e-1"));
check("R2", "a FINISHED stop whose status was flipped back to scheduled stays on Thu 12-03 (it happened)", byId("thu-b-1").scheduledDate === "2026-12-03", byId("thu-b-1").scheduledDate);
check("R3", "a leftover stop next to the customer's booked 03-04 visit is not moved onto it (no second 03-04 stop)", byId("thu-f-1").scheduledDate === "2026-12-03" && jobs.filter(r => r.customerId === "thu-f" && r.scheduledDate === "2027-03-04").length === 1, jobs.filter(r => r.customerId === "thu-f").map(r => r.scheduledDate));
check("R4", "started stops (arrived, in progress) are never moved", byId("thu-a-1").scheduledDate === "2026-12-03" && byId("thu-c-1").scheduledDate === "2026-12-03", [byId("thu-a-1").scheduledDate, byId("thu-c-1").scheduledDate]);
check("R5", "a weekly stop missed on Thu 11-19 goes to the next Thursday from today (12-10), not a week further", byId("wk-1-1").scheduledDate === "2026-12-10", byId("wk-1-1").scheduledDate);
const rolledAgain = await lib.rollForwardTrashStops(H);
check("R6", "a second run moves nothing more", rolledAgain.moved === 0, { first: rolled, second: rolledAgain });
check("R7", "a stop marked Cans not out (still 'scheduled') stays on Thu 12-03; it isn't moved to 03-04 with its fee (which blocks the next Cans not out)", byId("thu-i-1").scheduledDate === "2026-12-03", { date: byId("thu-i-1").scheduledDate, fee: byId("thu-i-1").inconvenienceFeeCharged });

const before = jobs.length;
const booked = await lib.ensureNextTrashVisits(H);
const newRows = jobs.slice(before);
const nextOf = id => newRows.filter(r => r.customerId === id);
check("E1", "finished visit whose status was flipped back to in progress: next visit booked Thu 2027-03-04", nextOf("thu-a").length === 1 && nextOf("thu-a")[0].scheduledDate === "2027-03-04", nextOf("thu-a"));
check("E2", "finished visit flipped back to scheduled: next visit booked 2027-03-04", nextOf("thu-b").length === 1 && nextOf("thu-b")[0].scheduledDate === "2027-03-04", nextOf("thu-b"));
check("E3", "stop left in progress after Cans not out: next visit booked 2027-03-04 (stays on the cycle)", nextOf("thu-c").length === 1 && nextOf("thu-c")[0].scheduledDate === "2027-03-04", nextOf("thu-c"));
check("E4", "visit finished without a finish time (Crew page, end-of-day sweep): next visit booked", nextOf("thu-d").length === 1 && nextOf("thu-d")[0].scheduledDate === "2027-03-04", nextOf("thu-d"));
check("E5", "an old cancelled visit (September no-show) doesn't stop the customer's next visit being booked", nextOf("thu-g").length === 1, nextOf("thu-g"));
check("E6", "a customer taken off the schedule gets no next visit", nextOf("thu-h").length === 0, nextOf("thu-h"));
check("E7", "customers who already have a visit coming get nothing (Wednesday customers, the missed and leftover stops)", ["wed-1", "wed-2", "wed-3", "thu-e", "thu-f", "wk-1"].every(c => nextOf(c).length === 0), newRows.map(r => r.customerId));
check("E8", "a stop the crew is at right now (today, in progress) doesn't get a next visit yet", nextOf("sat-1").length === 0, nextOf("sat-1"));
check("E9", "a visit finished 16 days ago whose next visit never saved gets it (Thu 2027-02-18), not only ones from the last 3 days", nextOf("nov-w").length === 1 && nextOf("nov-w")[0].scheduledDate === "2027-02-18", nextOf("nov-w"));
{
  const r = nextOf("thu-a")[0] || {};
  const ok = r.status === "scheduled" && r.amount === 26.5 && r.tax === 1.5 && r.taxRate === 6 && r.cansCount === 2 && r.notes === "Side of the garage" && r.dayAssignmentConfirmed === true
    && !r.completedAt && !r.arrivedAt && !(r.tags || []).length && r.isRecurring === true && r.recurringInterval === 13;
  check("E10", "the booked visit carries price, tax, cans, notes and the repeat; it is open, not started, and drops the 'Card failed' tag", ok, r);
}
check("E12", "the Cans not out customer gets a clean next visit on Thu 2027-03-04 (no fee, no note copied)", nextOf("thu-i").length === 1 && nextOf("thu-i")[0].scheduledDate === "2027-03-04"
  && !nextOf("thu-i")[0].inconvenienceFeeCharged && !/Cans not out/.test(JSON.stringify(nextOf("thu-i")[0].commLog || [])), nextOf("thu-i"));
const booked2 = await lib.ensureNextTrashVisits(H);
check("E11", "a second run books nothing more (never twice)", booked2.booked === 0, { first: booked, second: booked2 });

// ═══ Day texts ═════════════════════════════════════════════════════════════
const dayTexts = async (iso, build) => { reset(); build(); setClock(iso); const r = await runTexts(); return r; };
// Saturday 12-05 stops: one plain, one with two rows (duplicate), one finished, one cancelled, one the crew is at.
const satDay = () => {
  cust("s-plain", "7175550301"); row("s-plain-1", "s-plain", "2026-12-05");
  cust("s-dup", "7175550302"); row("s-dup-1", "s-dup", "2026-12-05"); row("s-dup-2", "s-dup", "2026-12-05", { scheduledTime: "10:00" });
  cust("s-done", "7175550303"); row("s-done-1", "s-done", "2026-12-05", { status: "completed", completedAt: "2026-12-05T13:00:00Z" });
  cust("s-flip", "7175550304"); row("s-flip-1", "s-flip", "2026-12-05", { status: "scheduled", completedAt: "2026-12-05T13:30:00Z" });
  cust("s-off", "7175550305"); row("s-off-1", "s-off", "2026-12-05", { status: "cancelled" });
  cust("s-here", "7175550306"); row("s-here-1", "s-here", "2026-12-05", { status: "in_progress", arrivedAt: Date.parse("2026-12-05T13:50:00Z") });
};
await dayTexts("2026-12-05T11:59:00Z", satDay); // 6:59am Eastern
check("T1", "no 'cleaning is today' text before 7am Eastern (6:59)", texts.length === 0, texts);
await dayTexts("2026-12-05T12:00:00Z", satDay); // 7:00am Eastern
const got = id => textsTo(id).length;
check("T2", "at 7:00am Eastern today's customer gets one text", got("s-plain") === 1, texts);
check("T3", "a customer with two rows that day gets ONE text", got("s-dup") === 1, texts);
check("T4", "no text for a finished stop, a stop finished then flipped back, or a cancelled one", got("s-done") === 0 && got("s-flip") === 0 && got("s-off") === 0, texts);
check("T5", "no 'cleaning is today' text to a customer the crew is already at", got("s-here") === 0, texts);
await runTexts();
check("T6", "a second run the same day sends nothing more", texts.filter(t => t.to === "+17175550301").length === 1, texts);
await dayTexts("2026-12-05T23:00:00Z", satDay); // 6:00pm Eastern
check("T7", "no day-of text at 6:00pm Eastern (window is 7am-6pm)", texts.filter(t => /is today/.test(t.text)).length === 0, texts);
// Evening before: Friday 12-04 at 8:30pm Eastern is already Saturday in UTC.
await dayTexts("2026-12-05T01:30:00Z", satDay);
check("T8", "evening text at 8:30pm Eastern Friday goes to Saturday's customers ('tomorrow (Saturday)'), even though it's Saturday in UTC", got("s-plain") === 1 && /tomorrow \(Saturday\)/.test(texts[0]?.text || ""), texts);
await dayTexts("2026-12-05T02:00:00Z", satDay); // 9:00pm Eastern
check("T9", "no evening text at 9:00pm Eastern (window is 5pm-9pm)", texts.length === 0, texts);
// Spring clock change: Monday 2027-03-15 is on daylight time (UTC-4).
await dayTexts("2027-03-15T10:30:00Z", () => { cust("m-1", "7175550311"); row("m-1-1", "m-1", "2027-03-15"); }); // 6:30am EDT
const early = texts.length;
await dayTexts("2027-03-15T11:00:00Z", () => { cust("m-1", "7175550311"); row("m-1-1", "m-1", "2027-03-15"); }); // 7:00am EDT
check("T10", "after the clock change the 7am window follows Eastern daylight time (6:30am EDT none, 7:00am EDT sent)", early === 0 && texts.length === 1, { early, at7: texts.length });
// A visit moved for one time only (usual Thu 12-10, this time Fri 12-11).
const moved = () => { cust("mv", "7175550321"); row("mv-1", "mv", "2026-12-11", { tags: ["usual-cycle:2026-12-10"] }); };
await dayTexts("2026-12-10T14:00:00Z", moved);
const onUsual = texts.length;
await dayTexts("2026-12-11T14:00:00Z", moved);
check("T11", "a visit moved for one time only gets its text on the new day (Fri 12-11), not the usual one (Thu 12-10)", onUsual === 0 && texts.length === 1, { onUsual, onNew: texts.length });
// Leftover rows from Thu 12-03 three months later (evening before Thu 2027-03-04).
const leftovers = () => {
  // Stop started and never closed; the customer's real next visit was moved to Friday 03-05.
  cust("lo-a", "7175550331"); row("lo-a-1", "lo-a", "2026-12-03", { status: "in_progress", arrivedAt: Date.parse("2026-12-03T15:00:00Z") }); row("lo-a-next", "lo-a", "2027-03-05");
  // Finished (status flipped back); the customer skipped 03-04, so the visit moved to 06-03.
  cust("lo-b", "7175550332"); row("lo-b-1", "lo-b", "2026-12-03", { status: "in_progress", completedAt: "2026-12-03T15:30:00Z" }); row("lo-b-next", "lo-b", "2027-06-03");
  cust("lo-c", "7175550333"); row("lo-c-next", "lo-c", "2027-03-04"); // a normal 03-04 stop
};
await dayTexts("2027-03-03T23:30:00Z", leftovers); // Wed 6:30pm Eastern
check("T12", "a stop started on 12-03 and never closed doesn't text its customer for 03-04 (their visit is Friday 03-05)", got("lo-a") === 0, texts);
check("T13", "a customer who skipped 03-04 gets no text for it (their old finished-then-flipped stop doesn't count)", got("lo-b") === 0, texts);
check("T14", "the real 03-04 customer gets the evening text", got("lo-c") === 1, texts);
// Claims: a failed send is retried next run; a refused number (STOP) is not.
const claims = () => { satDay(); failPhones.set("+17175550301", { code: 30008, message: "Unknown error" }); failPhones.set("+17175550306", { code: 21610, message: "replied STOP" }); };
await dayTexts("2026-12-05T15:00:00Z", () => { claims(); jobs.find(r => r.id === "s-here-1").status = "scheduled"; delete jobs.find(r => r.id === "s-here-1").arrivedAt; });
const claimOf = id => records.get(`${OWNER}|trash_day_text|${id}@2026-12-05`);
check("T15", "a send that failed gives its claim back (no 'sending' claim left behind)", !claimOf("s-plain"), claimOf("s-plain"));
check("T16", "a number Twilio refused for good (replied STOP) keeps its claim, so it isn't retried every 5 minutes", claimOf("s-here")?.data?.status === "failed", claimOf("s-here"));
failPhones.clear();
await runTexts();
check("T17", "the next run sends the text that failed", textsTo("s-plain").length === 1 && textsTo("s-here").length === 0, texts);

if (OLD) console.log("\n(old code: the failing checks are the audit's findings)");
done();
