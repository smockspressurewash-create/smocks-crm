// node scripts/e2e/trash-audit-finish.mjs [--old]
// Trash can audit: finishing a stop and what follows it, against a fake
// Supabase (an in-memory jobs table), fake Stripe and fake texting, on a fixed
// clock (Saturday 2026-12-05, America/New_York). Synthetic data only.
//   - the "next visit already booked?" check (one-time moved visits, a jobs
//     table without a "title" column)
//   - booking the next visit after a finish: once, on the right date, a clean
//     copy (price, discount, tax, cans, notes kept; paid / tags / notes of
//     the visit dropped), nothing left on screen when the save fails
//   - the card charge on finish: sales tax from the trash can switch and the
//     business rate, discounts, never twice, paid jobs skipped
//   - Cans not out: fee + tax charged once, one text, a second device can't
//     repeat it, an uncharged fee is flagged for the office
//   - every way of finishing on the Jobs and Crew pages books the next visit
import { load, check, skip, done, OLD, exists, readSrc, fakeSupabase, opArgs, setClock } from "./trash-audit-lib.mjs";

process.env.TZ = "America/New_York";
setClock("2026-12-05T15:00:00Z");

const hasFinish = exists("src/lib/finishVisit.ts");
const app = await load(`
  export { nextVisitBookedOnServer } from "./src/lib/jobStatusGuard.ts";
  export { chargeOnFinish } from "./src/lib/autoCharge.ts";
  export { cansNotOut, cansNotOutFee } from "./src/lib/cansNotOut.ts";
  ${hasFinish ? 'export { bookNextVisit, finishPatch } from "./src/lib/finishVisit.ts";' : ""}
`);

// ── A tiny jobs table behind the fake Supabase client ─────────────────────
let rows = [], inserts = [], updates = [], noTitleColumn = false, failInsert = false;
const reset = () => { rows = []; inserts = []; updates = []; noTitleColumn = false; failInsert = false; };
const val = v => (v === undefined || v === null ? null : String(v));
const matches = (r, ops) => ops.every(([op, ...a]) => {
  const x = val(r[a[0]]);
  if (op === "eq") return x === val(a[1]);
  if (op === "neq") return x !== val(a[1]);
  if (op === "gt") return x !== null && x > String(a[1]);
  if (op === "gte") return x !== null && x >= String(a[1]);
  if (op === "lt") return x !== null && x < String(a[1]);
  if (op === "in") return a[1].map(String).includes(x);
  if (op === "is") return (r[a[0]] ?? null) === a[1];
  if (op === "not" && a[1] === "in") return !String(a[2]).replace(/[()]/g, "").split(",").includes(x);
  return true; // select, order, limit, single...
});
const db = fakeSupabase(c => {
  const sel = opArgs(c, "select")[0]?.[0];
  if (noTitleColumn && sel && /\btitle\b/.test(sel)) return { data: null, error: { message: 'column jobs.title does not exist' } };
  const ins = opArgs(c, "insert")[0];
  if (ins) {
    if (failInsert) return { data: null, error: { message: "network error (test)" } };
    const list = Array.isArray(ins[0]) ? ins[0] : [ins[0]];
    inserts.push(...list); rows.push(...list.map(x => ({ ...x })));
    return { data: list.map(x => ({ id: x.id })), error: null };
  }
  const hit = c.table === "jobs" ? rows.filter(r => matches(r, c.ops)) : [];
  const upd = opArgs(c, "update")[0];
  if (upd) { hit.forEach(r => Object.assign(r, upd[0])); updates.push(upd[0]); return { data: hit.map(r => ({ id: r.id })), error: null }; }
  const pick = r => (!sel || sel.trim() === "*") ? { ...r } : Object.fromEntries(sel.split(",").map(k => k.trim()).filter(k => k in r).map(k => [k, r[k]]));
  return { data: hit.map(pick), error: null };
});
globalThis.__fakes.supabase = db.client;
let charges = [], texts = [];
globalThis.__fakes.stripe = {
  chargeSavedPaymentMethod: async (cus, pm, cents, cur, desc) => { charges.push({ cus, pm, cents, desc }); return { status: "succeeded", id: "pi_demo_" + charges.length }; },
  sendPaymentReceipt: async () => ({}),
  matchStripeCards: async () => ({}),
};
globalThis.__fakes.messaging = {
  twilioSend: async (_s, to, body) => { texts.push({ to, body }); return { sid: "SMdemo" }; },
  logOutboundSmsToInbox: async () => ({}),
  sendEmail: async () => ({}),
  getFreshOwnerGoogleToken: async () => null,
};

const OWNER = "owner-demo";
const Q = { serviceCategory: "trash_can", isRecurring: true, recurringMode: "weeks", recurringInterval: 13, recurringFreq: "quarterly", dayAssignmentConfirmed: true, owner_id: OWNER };
const visit = (id, date, extra = {}) => ({ id, customerId: "cust-a", scheduledDate: date, status: "scheduled", amount: 31.8, tax: 1.8, taxRate: 6, discounts: [], cansCount: 3, notes: "Cans behind the shed", tags: [], commLog: [], crew: ["emp-1"], scheduledTime: "09:40", ...Q, ...extra });
const customer = { id: "cust-a", firstName: "Demo", lastName: "Customer", phone: "7175550100", stripeCustomerId: "cus_demo", savedPaymentMethodId: "pm_demo" };
const settings = { stripePublishableKey: "pk_test_demo", trashAutoCharge: true, taxRate: 6, companyName: "Demo Cans Co", trashCanInconvenienceFeeAmount: 15 };

// ── Is the next visit already booked? ─────────────────────────────────────
{
  reset();
  const done = visit("v-1203", "2026-12-03", { status: "completed", completedAt: "2026-12-03T15:00:00Z" });
  rows.push(done, visit("v-0311", "2027-03-11", { tags: ["usual-cycle:2027-03-04"] })); // next visit moved one time to Thu 03-11
  const r = await app.nextVisitBookedOnServer(done, "2027-03-04");
  check("S1", "next visit already on the server but moved one time (03-11 instead of 03-04): seen as booked, so no second visit", r === true, r);
  reset();
  noTitleColumn = true; // the jobs table has no "title" column (no migration creates one)
  rows.push(done, visit("v-0304", "2027-03-04"));
  const r2 = await app.nextVisitBookedOnServer(done, "2027-03-04");
  check("S2", "next visit on the exact date, jobs table without a 'title' column: seen as booked (the old read failed and said 'not booked')", r2 === true, r2);
}

// ── Booking the next visit after a finish ─────────────────────────────────
if (!hasFinish) {
  // The old code had no shared helper: each screen booked (or didn't) on its
  // own. What its copies got wrong is checked by trash-audit-dates D13-D15
  // and P1-P3 below.
  ["N1", "N2", "N3", "N4", "N5"].forEach(id => skip(id, "next visit booking (lib/finishVisit.ts)", "new shared helper; not in the old code"));
} else {
  reset();
  const finished = visit("v-1203", "2026-12-03", {
    status: "completed", completedAt: "2026-12-03T15:00:00Z", discounts: [{ id: "d1", label: "Discount", type: "amount", value: 5 }],
    tags: ["usual-cycle:2026-12-02", "Card failed", "VIP"], paymentStatus: "Paid", amountCollected: 26.8, invoiceSentAt: "2026-12-03", googleEventId: "ev-old",
    commLog: [{ id: "c1", type: "note", note: "Charged" }], arrivedAt: 1, clockInAt: null, loggedHours: 0.3, photos: [{ url: "x" }],
  });
  rows.push(finished);
  let local = [finished];
  const setJobs = fn => { local = fn(local); };
  const toasts = [];
  const r = await app.bookNextVisit({ job: finished, jobs: local, setJobs, toast: m => toasts.push(m), ownerId: OWNER });
  const n = inserts[0] || {};
  check("N1", "finish Thu 12-03 (moved one time from Wed 12-02): one next visit booked, on the usual cycle Wed 2027-03-03", r.result === "booked" && inserts.length === 1 && n.scheduledDate === "2027-03-03", { r, n });
  check("N2", "the next visit keeps price, discount, tax, cans, notes, crew, time and repeat",
    n.amount === 31.8 && n.tax === 1.8 && n.taxRate === 6 && n.discounts?.[0]?.value === 5 && n.cansCount === 3 && n.notes === "Cans behind the shed" && n.crew?.[0] === "emp-1" && n.scheduledTime === "09:40" && n.recurringInterval === 13, n);
  check("N3", "the next visit is clean: open, not paid or invoiced, no one-time tags (usual-cycle, Card failed), no notes/photos/calendar event of the visit; other tags kept",
    n.status === "scheduled" && !n.completedAt && !n.arrivedAt && !("paymentStatus" in n) && !("amountCollected" in n) && !("invoiceSentAt" in n) && !n.googleEventId
    && JSON.stringify(n.tags) === JSON.stringify(["VIP"]) && (n.commLog || []).length === 0 && (n.photos || []).length === 0 && n.loggedHours === 0, n);
  const again = await app.bookNextVisit({ job: finished, jobs: local, setJobs, ownerId: OWNER });
  const otherDevice = await app.bookNextVisit({ job: finished, jobs: [finished], setJobs: () => {}, ownerId: OWNER });
  check("N4", "finishing the same stop again (double tap here, or a second device that doesn't have the new visit) books nothing more", again.result === "exists" && otherDevice.result === "exists" && inserts.length === 1, { again, otherDevice, inserts: inserts.length });
  reset();
  failInsert = true;
  const weekly = visit("w-1119", "2026-11-19", { status: "completed", completedAt: "2026-12-05T14:00:00Z", recurringMode: "weekdays", recurringWeekdays: [4], recurringInterval: 1, recurringFreq: "weekly" });
  let screen = [weekly];
  const fail = await app.bookNextVisit({ job: weekly, jobs: screen, setJobs: fn => { screen = fn(screen); }, ownerId: OWNER });
  check("N5", "a weekly stop of Thu 11-19 finished late (today) is booked from today on (Thu 12-10, not 11-26 in the past); a failed save leaves no phantom visit on screen",
    fail.nextDate === "2026-12-10" && fail.result === "failed" && screen.length === 1, { fail, screen: screen.map(x => x.id) });
}

// ── Card charge on finish ─────────────────────────────────────────────────
{
  reset();
  const saved = [];
  const job = visit("c-1", "2026-12-05", { amount: 30, tax: 0, taxRate: undefined, discounts: [{ id: "d", type: "amount", value: 5 }] });
  rows.push({ ...job });
  charges = [];
  await app.chargeOnFinish({ job, customer, settings, saveJob: (id, p) => { saved.push(p); Object.assign(rows.find(x => x.id === id), p); return { error: null }; } });
  check("C1", "trash stop $30 with a $5 discount, no tax saved, tax on at 6%: charges $26.50 ($25 + $1.50) and marks it paid", charges.length === 1 && charges[0].cents === 2650 && saved[0]?.paymentStatus === "Paid" && saved[0]?.tax === 1.5, { charges, saved });
  await app.chargeOnFinish({ job, customer, settings, saveJob: () => ({}) });
  check("C2", "finishing it again (double tap) charges nothing more", charges.length === 1, charges);
  const job2 = visit("c-2", "2026-12-05", { amount: 30, tax: 0, taxRate: undefined });
  rows.push({ ...job2 });
  await app.chargeOnFinish({ job: job2, customer, settings: { ...settings, trashCanTaxOn: false }, saveJob: () => ({}) });
  check("C3", "with 'no sales tax on trash cans' set: charges $30.00", charges.length === 2 && charges[1].cents === 3000, charges);
  const job3 = visit("c-3", "2026-12-05");
  rows.push({ ...job3, paymentStatus: "Paid" }); // paid on another device already
  await app.chargeOnFinish({ job: job3, customer, settings, saveJob: () => ({}) });
  check("C4", "a stop already paid on another device (this screen's copy is old) is not charged", charges.length === 2, charges);
}

// ── Cans not out ──────────────────────────────────────────────────────────
{
  const run = async (job, cust, canCharge = true) => {
    const saved = [];
    await app.cansNotOut({ job, customer: cust, settings, toast: () => {}, saveJob: p => { saved.push(p); const r = rows.find(x => x.id === job.id); if (r) Object.assign(r, p); return { error: null }; }, canCharge });
    return saved;
  };
  reset(); charges = []; texts = [];
  const j1 = visit("k-1", "2026-12-05");
  rows.push({ ...j1 });
  const s1 = await run(j1, customer);
  check("K1", "cans not out with a card on file: one $15.90 charge ($15 fee + 6% tax), one text, the fee saved on the stop", charges.length === 1 && charges[0].cents === 1590 && texts.length === 1 && s1[0]?.inconvenienceFeeCharged === 15.9, { charges, texts: texts.length, saved: s1 });
  // A second device whose copy of the stop is from before the first tap.
  const s2 = await run(j1, customer);
  check("K2", "the same stop from a second device (its copy is old): no second charge, no second text", charges.length === 1 && texts.length === 1 && s2.length === 0, { charges: charges.length, texts: texts.length });
  const j3 = visit("k-3", "2026-12-05");
  rows.push({ ...j3 });
  const s3 = await run(j3, { ...customer, stripeCustomerId: "", savedPaymentMethodId: "" });
  check("K3", "no card on file: nothing charged, the fee is flagged for the office to collect (Trash Cans page)", charges.length === 1 && s3[0]?.inconvenienceFeePendingConfirmation === true, s3);
  const j4 = visit("k-4", "2026-12-05");
  rows.push({ ...j4 });
  const s4 = await run(j4, customer, false);
  check("K4", "a crew login that can't charge cards: the fee is flagged for the office", charges.length === 1 && s4[0]?.inconvenienceFeePendingConfirmation === true, s4);
}

// ── Every way of finishing books the next visit ───────────────────────────
{
  const jobsPage = readSrc("src/components/pages/JobsPage.tsx");
  const moveFn = jobsPage.slice(jobsPage.indexOf("const move = ("), jobsPage.indexOf("// Job completed thank-you text"));
  check("P1", "Jobs page: finishing by swipe goes through the same booking as the Complete button (move() books the next visit)", /bookNextVisit\(/.test(moveFn), moveFn.slice(0, 200));
  const bulk = jobsPage.slice(jobsPage.indexOf('{["scheduled", "in_progress", "completed", "cancelled"].map('), jobsPage.indexOf('{["scheduled", "in_progress", "completed", "cancelled"].map(') + 2500);
  check("P2", "Jobs page: a bulk change to completed books each repeating job's next visit", /bookNextVisit\(/.test(bulk), bulk.slice(0, 300));
  const crew = readSrc("src/components/pages/CrewView.tsx");
  const mark = crew.slice(crew.indexOf("Mark this job complete anyway?"), crew.indexOf("Mark this job complete anyway?") + 1500);
  check("P3", "Crew page: Mark Complete saves the finish time, charges the card and books the next visit like every other Finish",
    /finishPatch\(/.test(mark) && /chargeOnFinish\(/.test(mark) && /bookNextVisit\(/.test(mark), mark.slice(0, 300));
}

if (OLD) console.log("\n(old code: the failing checks are the audit's findings)");
done();
