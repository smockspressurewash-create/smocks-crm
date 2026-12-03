// node scripts/e2e/route-logic.mjs — checks the trash route optimizer and the
// job-sync helpers as plain functions (no browser, nothing real contacted).
// Bundles src/lib with esbuild, with lib/supabase.ts swapped for a small fake.
// Realistic York / Harrisburg PA stops.
import { build } from "esbuild";
import path from "node:path";
import os from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const out = path.join(os.tmpdir(), "route-logic-" + Date.now() + ".mjs");
const lib = path.join(repo, "src/lib").split(path.sep).join("/");
const fakeSupabase = {
  name: "fake-supabase",
  setup(b) {
    b.onResolve({ filter: /\/supabase$/ }, a => (a.importer.includes(path.join("src", "lib")) || a.importer.includes("src/lib") ? { path: "fake-supabase", namespace: "fake" } : null));
    b.onLoad({ filter: /.*/, namespace: "fake" }, () => ({
      contents: `export const supabase = globalThis.__fakeSupabase; export const clearLocalAuthSession = () => {}; export const isPublicCustomerHash = () => false; export const getStoredGoogleConnection = () => null; export const setStoredGoogleToken = () => {}; export const fetchOwnerGoogleToken = async () => null;`,
      loader: "js",
    }));
  },
};
await build({
  stdin: { contents: `export * from "${lib}/utils.ts"; export * from "${lib}/jobStatusGuard.ts"; export * from "${lib}/skipVisit.ts"; export * from "${lib}/salesTax.ts"; export { autoChargeEligible } from "${lib}/autoCharge.ts"; export { pickNextStop } from "${lib}/onMyWay.ts";`, resolveDir: repo, loader: "ts" },
  bundle: true, format: "esm", platform: "browser", outfile: out, logLevel: "error", plugins: [fakeSupabase],
  define: { "import.meta.env.VITE_SUPABASE_URL": '"https://x.supabase.co"', "import.meta.env.VITE_SUPABASE_ANON_KEY": '"anon"' },
});

// Fake browser bits + fake Supabase (records the last update chain).
const store = new Map();
globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k), clear: () => store.clear() };
globalThis.window = globalThis.window || { location: { hash: "", origin: "http://x", pathname: "/" }, addEventListener() {}, confirm: () => true };
const calls = [];
const chain = (table) => {
  const c = { table, ops: [] };
  const api = new Proxy({}, { get: (_, op) => op === "then" ? (res, rej) => Promise.resolve(globalThis.__dbAnswer(c)).then(res, rej) : (...args) => { c.ops.push([op, ...args]); return api; } });
  calls.push(c);
  return api;
};
globalThis.__fakeSupabase = { from: chain };
globalThis.__dbAnswer = () => ({ data: [], error: null });

const m = await import(pathToFileURL(out).href);
let pass = 0, fail = 0;
const check = (name, ok, ev) => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || ev === undefined ? "" : "\n   " + JSON.stringify(ev).slice(0, 600)}`); };

// ── Stops ───────────────────────────────────────────────────────────────────
const P = (id, lat, lng, extra = {}) => ({ id, lat, lng, estMinutes: 10, ...extra });
const SHOP = { lat: 39.9626, lng: -76.7277 };              // downtown York
const york = [
  P("west-york", 39.9526, -76.7605), P("springettsbury", 39.9780, -76.6720), P("dover", 40.0018, -76.8505),
  P("red-lion", 39.9009, -76.6058), P("east-york", 39.9727, -76.6866), P("north-york", 39.9768, -76.7341),
];
const hbg = [P("harrisburg", 40.2732, -76.8867), P("camp-hill", 40.2398, -76.9197), P("mechanicsburg", 40.2143, -77.0086)];
const d = (a, b) => m.haversineMiles(a.lat, a.lng, b.lat, b.lng);
const len = (path, start) => path.reduce((s, p, i) => s + (i ? d(path[i - 1], p) : start ? d(start, p) : 0), 0);
const perms = a => a.length <= 1 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map(r => [x, ...r]));
const best = (stops, start) => Math.min(...perms(stops).map(p => len(p, start)));
const sameSet = (a, b) => a.length === b.length && [...a].map(x => x.id).sort().join() === [...b].map(x => x.id).sort().join();

// R1-R3 orderStopsShortest
{
  const stops = [...york, ...hbg.slice(0, 2)];
  const o = m.orderStopsShortest(stops, SHOP);
  const opt = best(stops, SHOP);
  check("R1 with a start (York shop): every stop once, drive within 3% of the true shortest (brute force, 8 stops)", sameSet(o, stops) && len(o, SHOP) <= opt * 1.03, { got: len(o, SHOP).toFixed(2), opt: opt.toFixed(2), order: o.map(x => x.id) });
  const firstHbg = o.findIndex(x => hbg.some(h => h.id === x.id));
  check("R2 York stops are all done before driving up to Harrisburg (no back-and-forth across the river)", o.slice(firstHbg).every(x => hbg.some(h => h.id === x.id)), o.map(x => x.id));
  const o2 = m.orderStopsShortest(stops, null);
  const opt2 = Math.min(...perms(stops).map(p => len(p, null)));
  check("R3 no start address: best open route (any first stop), within 3% of the true shortest", sameSet(o2, stops) && len(o2, null) <= opt2 * 1.03, { got: len(o2, null).toFixed(2), opt: opt2.toFixed(2) });
  const o3 = m.orderStopsShortest(stops, { lat: 40.2600, lng: -76.9000 });
  check("R4 start in Harrisburg: the route begins with the Harrisburg-area stops", hbg.some(h => h.id === o3[0].id) && hbg.some(h => h.id === o3[1].id), o3.map(x => x.id));
  check("R5 zero / one stop: returned as is", m.orderStopsShortest([], SHOP).length === 0 && m.orderStopsShortest([york[0]], null)[0].id === "west-york");
  const twins = [P("dup-a", 39.9626, -76.7277), P("dup-b", 39.9626, -76.7277), york[1]];
  check("R6 two stops at the same spot (two customers, same address): both kept", sameSet(m.orderStopsShortest(twins, SHOP), twins));
}

// R7-R10 orderWithLocks
{
  const cur = [york[2], york[0], york[3], york[1], york[4], york[5], hbg[0]]; // a messy saved order
  const locked = new Set([york[2].id, york[0].id, york[4].id]);             // positions 1, 2, 5
  const o = m.orderWithLocks(cur, locked, SHOP);
  check("R7 locked stops stay exactly at positions 1, 2 and 5", o[0].id === york[2].id && o[1].id === york[0].id && o[4].id === york[4].id, o.map(x => x.id));
  check("R8 every stop still there once; route no longer than the saved one", sameSet(o, cur) && len(o, SHOP) <= len(cur, SHOP) + 1e-9, { before: len(cur, SHOP).toFixed(2), after: len(o, SHOP).toFixed(2) });
  const noCoords = { id: "no-map", estMinutes: 10 };
  const cur2 = [york[0], noCoords, york[3], york[1], york[5]];
  const o2 = m.orderWithLocks(cur2, new Set(), SHOP);
  check("R9 a stop with no map location keeps its place", o2[1].id === "no-map" && sameSet(o2, cur2), o2.map(x => x.id));
  const all = m.orderWithLocks(cur, new Set(cur.map(x => x.id)), SHOP);
  check("R10 everything locked: order unchanged", all.map(x => x.id).join() === cur.map(x => x.id).join());
}

// R11-R15 buildOptimizedRoute (times, no-coords stops, lunch, hand order)
{
  const stops = [...york.map((s, i) => ({ ...s, scheduledTime: `0${9 + (i % 1)}:${String(i * 5).padStart(2, "0")}` })), { id: "no-map-late", estMinutes: 10, scheduledTime: "11:00" }, { id: "no-map-early", estMinutes: 10, scheduledTime: "08:00" }];
  const r = m.buildOptimizedRoute(stops, { start: SHOP });
  const jobs = r.filter(e => e.kind === "job");
  check("R11 stops without a map location go last, earliest saved time first", jobs.slice(-2).map(e => e.jobId).join() === "no-map-early,no-map-late", jobs.map(e => e.jobId));
  const times = jobs.map(e => e.startMinutes);
  check("R12 arrival times only go forward and each drive is at least 3 min", times.every((t, i) => !i || t > times[i - 1]) && jobs.slice(1).every(e => e.driveMinutes >= 3), jobs.map(e => [e.jobId, e.startMinutes, e.driveMinutes]));
  check("R13 first stop has no drive (day starts there)", jobs[0].startMinutes === 0 && jobs[0].driveMinutes === 0, jobs[0]);
  const lunch = m.buildOptimizedRoute(stops.map(s => ({ ...s, estMinutes: 45 })), { start: SHOP, lunchMinutes: 30, lunchEarliestMinutes: 240 });
  const li = lunch.findIndex(e => e.kind === "lunch");
  check("R14 lunch goes in once, after 4 hours of work", lunch.filter(e => e.kind === "lunch").length === 1 && lunch[li].afterMinutes >= 240, lunch.map(e => e.kind === "lunch" ? "LUNCH@" + e.afterMinutes : e.startMinutes));
  const hand = [york[3], york[0], york[5]];
  const kept = m.buildOptimizedRoute(hand, { start: SHOP, keepOrder: true }).filter(e => e.kind === "job").map(e => e.jobId);
  check("R15 a hand-made order is kept as is (only times worked out)", kept.join() === hand.map(x => x.id).join(), kept);
}

// R16-R18 repeat dates and skip
{
  const wk = { recurringMode: "weekdays", recurringWeekdays: [4], recurringFreq: "weekly", isRecurring: true };
  check("R16 weekly Thursday stop: Dec 3 2026 -> Dec 10, and Dec 31 -> Jan 7 (month/year rollover)", m.computeNextRecurringDate(wk, "2026-12-03") === "2026-12-10" && m.computeNextRecurringDate(wk, "2026-12-31") === "2027-01-07");
  const q = { recurringMode: "weeks", recurringInterval: 13, recurringFreq: "quarterly", isRecurring: true };
  const nq = m.computeNextRecurringDate(q, "2026-12-03");
  check("R17 quarterly trash stop (13 weeks) stays on its weekday", new Date(nq + "T12:00:00").getDay() === 4 && nq === "2027-03-04", nq);
  const today = m.localDateStr();
  const plan = m.skipVisitPlan({ ...wk, recurringWeekdays: [new Date(today + "T12:00:00").getDay()], scheduledDate: today, scheduledTime: "09:30", status: "in_progress", arrivedAt: 1, commLog: [] });
  check("R18 customer cancelled a weekly stop: moved a week ahead, keeps its time, back to scheduled, arrival cleared, note added", !!plan.nextDate && plan.nextDate > today && plan.patch.scheduledDate === plan.nextDate && plan.patch.status === "scheduled" && plan.patch.arrivedAt === null && !("scheduledTime" in plan.patch) && /skipped/.test(plan.patch.commLog[0].note), plan);
  const one = m.skipVisitPlan({ isRecurring: false, scheduledDate: today, commLog: [] });
  check("R19 one-time job cancelled: status cancelled, not moved", one.nextDate === null && one.patch.status === "cancelled" && !("scheduledDate" in one.patch), one);
}

// R20-R24 status guard + offline queue
{
  const s1 = m.splitGuardedStatus({ arrivedAt: 1, status: "in_progress" });
  check("R20 start status is split out to be sent guarded", s1.guardedStatus === "in_progress" && !("status" in s1.rest) && s1.rest.arrivedAt === 1);
  const s2 = m.splitGuardedStatus({ status: "scheduled", completedAt: null });
  check("R21 deliberate reopen (completedAt: null) is sent as is", s2.guardedStatus === null && s2.rest.status === "scheduled");
  check("R22 finish is never held back", m.splitGuardedStatus({ status: "completed", completedAt: "x" }).guardedStatus === null);
  check("R23 local copy: a finished job stays finished when an old start arrives", m.mergeGuarded({ status: "completed" }, { status: "in_progress", arrivedAt: 5 }).status === "completed" && m.mergeGuarded({ status: "scheduled" }, { status: "in_progress" }).status === "in_progress");
  calls.length = 0;
  await m.applyGuardedStatus("j-1", "in_progress");
  const ops = calls[0].ops.map(o => o[0] + ":" + o.slice(1).join("|"));
  check("R24 guarded status write = update ... where id = j-1 and status not in (completed,cancelled) ... select id", ops.join(" ") === "update:[object Object] eq:id|j-1 not:status|in|(completed,cancelled) select:id", ops);
  store.clear();
  m.queueOfflineJobPatch("j-1", { arrivedAt: 1, status: "in_progress" });
  m.queueOfflineJobPatch("j-1", { status: "completed", completedAt: "t" });
  m.queueOfflineJobPatch("j-1", { arrivedAt: 2, status: "in_progress" });
  const q1 = m.getPendingJobPatches()[0].patch;
  check("R25 offline queue: a start queued after a finish doesn't undo it", q1.status === "completed" && q1.completedAt === "t" && q1.arrivedAt === 2, q1);
  store.clear();
  m.queueOfflineJobPatch("j-2", { status: "completed", completedAt: "t" });
  m.queueOfflineJobPatch("j-2", { status: "scheduled", completedAt: null });
  check("R26 offline queue: a deliberate reopen still goes through", m.getPendingJobPatches()[0].patch.status === "scheduled");
  globalThis.__dbAnswer = c => c.ops.some(o => o[0] === "eq" && o[1] === "customerId") ? { data: [{ id: "next-1", status: "scheduled", serviceCategory: "trash_can", title: "Trash cans" }] } : { data: [{ id: "j-1", status: "completed", paymentStatus: "Paid" }] };
  check("R27 next visit already on the server is found (no second booking)", await m.nextVisitBookedOnServer({ id: "j-1", customerId: "c-1", serviceCategory: "trash_can", title: "Trash cans" }, "2026-12-10") === true
    && await m.nextVisitBookedOnServer({ id: "j-1", customerId: "c-1", serviceCategory: "trash_can", title: "House wash" }, "2026-12-10") === false);
  check("R28 server says the job is finished -> finishedOnServer", m.finishedOnServer(await m.fetchServerJob("j-1")) === true && m.finishedOnServer(null) === false);
  globalThis.__dbAnswer = () => new Promise(() => {}); // server never answers
  const t0 = Date.now(); const slow = await m.fetchServerJob("j-1", 300);
  check("R29 a server that never answers doesn't hang Finish (gives up, returns null)", slow === null && Date.now() - t0 < 2000);
  globalThis.__dbAnswer = () => ({ data: [], error: null });
}

// R30-R34 tax and auto-charge rules
{
  const s = { taxRate: 6 };
  const a = m.jobPriceWithTax({ amount: 65, serviceCategory: "trash_can" }, s);
  check("R30 untaxed $65 trash stop -> $3.90 tax, $68.90 total, saved back as amount 68.9/tax 3.9", a.tax === 3.9 && a.total === 68.9 && a.jobPatch.amount === 68.9 && a.jobPatch.tax === 3.9, a);
  const b = m.jobPriceWithTax({ amount: 68.9, tax: 3.9, taxRate: 6 }, s);
  check("R31 already taxed job is not taxed again", b.total === 68.9 && !b.jobPatch, b);
  check("R32 tax off on the job (taxRate 0) or trash tax switched off -> no tax", m.jobPriceWithTax({ amount: 65, taxRate: 0 }, s).total === 65 && m.jobPriceWithTax({ amount: 65, serviceCategory: "trash_can" }, { ...s, trashCanTaxOn: false }).total === 65);
  const disc = m.jobPriceWithTax({ amount: 65, discounts: [{ type: "amount", value: 5 }] }, s);
  check("R33 $5 discount comes off before tax ($60 + $3.60)", disc.total === 63.6, disc);
  const cust = { stripeCustomerId: "cus", savedPaymentMethodId: "pm" }, st = { stripePublishableKey: "pk", trashAutoCharge: true };
  check("R34 auto-charge only when: trash + switch on + card, or customer auto-charge on a repeating job; never when paid",
    m.autoChargeEligible({ amount: 65, serviceCategory: "trash_can" }, cust, st) === true
    && m.autoChargeEligible({ amount: 65, serviceCategory: "trash_can" }, cust, { ...st, trashAutoCharge: false }) === false
    && m.autoChargeEligible({ amount: 65, serviceCategory: "trash_can", paymentStatus: "Paid" }, cust, st) === false
    && m.autoChargeEligible({ amount: 65, serviceCategory: "trash_can" }, { stripeCustomerId: "cus" }, st) === false
    && m.autoChargeEligible({ amount: 350, isRecurring: true }, { ...cust, autoChargeRecurringJobs: true }, st) === true
    && m.autoChargeEligible({ amount: 350, isRecurring: false }, { ...cust, autoChargeRecurringJobs: true }, st) === false);
}

// R35 next stop for the on-my-way text
{
  const day = m.localDateStr();
  const J = (id, t, st = "scheduled") => ({ id, scheduledDate: day, scheduledTime: t, status: st });
  const fin = J("a", "09:00", "completed");
  check("R35 next stop = the next open stop today by time (skips done, cancelled, earlier open ones, other days)",
    m.pickNextStop(fin, [fin, J("early", "08:30"), J("done", "09:20", "completed"), J("x", "09:40", "cancelled"), J("b", "10:00"), J("c", "09:50"), { ...J("tmrw", "09:10"), scheduledDate: "2099-01-01" }])?.id === "c");
}

// R36-R37 a stop with no time (owner report 2026-12-03: David Geller's stop
// had no time and wasn't where it should be on the list)
{
  const york = { lat: 39.9626, lng: -76.7277 }, hbg = { lat: 40.2732, lng: -76.8867 };
  const A = { id: "york1", scheduledTime: "09:00", ...york };
  const B = { id: "hbg1", scheduledTime: "11:00", ...hbg };
  const C = { id: "hbg2", scheduledTime: "11:30", lat: 40.2800, lng: -76.8800 };
  const D = { id: "york-notime", scheduledTime: "", lat: 39.9650, lng: -76.7300 };
  const E = { id: "nowhere", scheduledTime: "" };
  const ids = m.orderDayStops([B, E, C, D, A]).map(x => x.id);
  check("R36 every stop kept; a York stop with no time goes with the York stop, not after Harrisburg; no time + no location goes last",
    ids.length === 5 && Math.abs(ids.indexOf("york-notime") - ids.indexOf("york1")) === 1 && ids.indexOf("york-notime") < ids.indexOf("hbg1") && ids[4] === "nowhere", ids);
  const ids2 = m.orderDayStops([{ ...D, id: "d1" }, { ...hbg, id: "h", scheduledTime: "" }]).map(x => x.id);
  check("R37 a day with no times at all still lists every stop", ids2.length === 2, ids2);
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
