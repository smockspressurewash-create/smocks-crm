// node scripts/e2e/route-day-logic.mjs [src/lib folder]
//
// The route-day fixes as plain functions (owner report 2026-12-05: route
// order coming undone, new stops at the bottom, finished stops "un-marking",
// numbers missing for quick dial). No browser, nothing real contacted:
// src/lib is bundled with esbuild and lib/supabase.ts is swapped for a fake.
// Made-up stops and customers only.
//
// Pass another src/lib folder (e.g. one exported from an older commit) to see
// which checks that code fails; helpers it doesn't have count as failures.
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const libDir = path.resolve(process.argv[2] || path.join(repo, "src/lib"));
const lib = libDir.split(path.sep).join("/");
const out = path.join(os.tmpdir(), "route-day-logic-" + Date.now() + ".mjs");
const fakeSupabase = {
  name: "fake-supabase",
  setup(b) {
    b.onResolve({ filter: /\/supabase$/ }, () => ({ path: "fake-supabase", namespace: "fake" }));
    b.onLoad({ filter: /.*/, namespace: "fake" }, () => ({
      contents: `export const supabase = globalThis.__fakeSupabase; export const clearLocalAuthSession = () => {}; export const isPublicCustomerHash = () => false; export const getStoredGoogleConnection = () => null; export const setStoredGoogleToken = () => {}; export const fetchOwnerGoogleToken = async () => null;`,
      loader: "js",
    }));
  },
};
const mods = ["utils", "jobSync", "stopRepair", "customerPhone", "jobOutbox"].filter(f => fs.existsSync(path.join(libDir, f + ".ts")));
await build({
  stdin: {
    contents: mods.map(f => `export * as ${f} from "${lib}/${f}.ts";`).join("\n") + `\nexport { pickNextStop } from "${lib}/onMyWay.ts";`,
    resolveDir: repo, loader: "ts",
  },
  bundle: true, format: "esm", platform: "browser", outfile: out, logLevel: "error", plugins: [fakeSupabase],
  define: { "import.meta.env.VITE_SUPABASE_URL": '"https://x.supabase.co"', "import.meta.env.VITE_SUPABASE_ANON_KEY": '"anon"' },
});

// Fake browser bits + a fake Supabase whose answers each check sets.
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
const U = m.utils || {}, S = m.jobSync, R = m.stopRepair, P = m.customerPhone, O = m.jobOutbox;
let pass = 0, fail = 0;
const check = async (name, fn) => {
  let ok = false, ev;
  try { const r = await fn(); ok = r === true || (Array.isArray(r) && r[0] === true); ev = Array.isArray(r) ? r[1] : undefined; }
  catch (e) { ev = "threw: " + (e && e.message); }
  ok ? pass++ : fail++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || ev === undefined ? "" : "\n   " + JSON.stringify(ev).slice(0, 500)}`);
};
const pad = n => String(n).padStart(2, "0");
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const TODAY = ymd(new Date());

// A straight road east of the depot: stop i sits at lng -76.9 + 0.01*i.
const at = i => ({ lat: 40.2 + (i % 2 ? 0.0004 : -0.0004), lng: -76.9 + 0.01 * i });
const stop = (i, time, extra = {}) => ({ id: "s" + i, scheduledDate: TODAY, scheduledTime: time, status: "scheduled", ...at(i), ...extra });

// ── Route order ─────────────────────────────────────────────────────────────
await check("D1 times saved without a leading zero sort as times: 9:30 before 10:00 (text sorting put 10:00 first)", () => {
  const o = U.orderDayStops([stop(2, "10:00"), stop(1, "9:30"), stop(3, "10:15")]).map(x => x.id);
  return [JSON.stringify(o) === JSON.stringify(["s1", "s2", "s3"]), o];
});
await check("D2 timeToMinutes reads 09:05, 9:05, 9:05 AM, 1:30 pm, 12:15 AM; no time is null", () => {
  const t = U.timeToMinutes;
  const got = [t("09:05"), t("9:05"), t("9:05 AM"), t("1:30 pm"), t("12:15 AM"), t(""), t(undefined)];
  return [JSON.stringify(got) === JSON.stringify([545, 545, 545, 810, 15, null, null]), got];
});
await check("D3 a stop with no time but a map location goes where it fits on the route, not at the bottom", () => {
  const day = [1, 2, 3, 4, 5, 6, 7, 8].map(i => stop(i, `${pad(9 + Math.floor(i / 6))}:${pad((i * 10) % 60)}`));
  const o = U.orderDayStops([...day, { id: "new", scheduledDate: TODAY, scheduledTime: "", lat: 40.2006, lng: -76.9 + 0.065 }]).map(x => x.id);
  return [o.indexOf("new") === 6, o];
});
await check("D4 adding a stop to a day: it goes where it adds the least driving, gets a time between its neighbours, and no other stop moves", () => {
  const times = ["09:00", "09:10", "09:20", "09:30", "09:40", "09:50", "10:00", "10:10", "10:20"];
  const day = times.map((t, k) => stop(k + 1, t));
  const spot = U.placeStopInDay(day, { lat: 40.2006, lng: -76.9 + 0.065 });
  const before = JSON.stringify(day.map(x => x.scheduledTime));
  const ok = !!spot && spot.index === 6 && spot.time > "09:50" && spot.time < "10:00" && JSON.stringify(day.map(x => x.scheduledTime)) === before;
  return [ok, spot];
});
await check("D5 a new stop before the first stop or after the last gets a time 10 minutes out; a day with no map locations gives no spot", () => {
  const day = [stop(3, "09:00"), stop(4, "09:30")];
  const first = U.placeStopInDay(day, at(1)), last = U.placeStopInDay(day, at(8));
  const none = U.placeStopInDay([{ id: "x", scheduledTime: "09:00" }], at(1));
  return [first?.index === 0 && first?.time === "08:50" && last?.index === 2 && last?.time === "09:40" && none === null, { first, last, none }];
});
await check("D6 the next stop after 9:50 is the 10:00 stop (text sorting called 10:00 earlier and skipped it, so no 'on my way' text)", () => {
  const fin = stop(1, "9:50", { status: "completed" });
  const next = m.pickNextStop(fin, [fin, stop(2, "10:00"), stop(3, "10:30")]);
  return [next?.id === "s2", next && next.id];
});
await check("D7 stops over several days come out day by day, each day in route order", () => {
  const tomorrow = ymd(new Date(Date.now() + 86400000));
  const o = U.routeOrder([{ ...stop(5, "08:00"), scheduledDate: tomorrow }, stop(2, "10:00"), stop(1, "9:30")]).map(x => x.id);
  return [JSON.stringify(o) === JSON.stringify(["s1", "s2", "s5"]), o];
});

await check("D8 two different addresses on the exact same map spot are named (a lookup that only found the street or town); one address shared by two customers is not", () => {
  if (!U.sameSpotStops) return [false, "no sameSpotStops"];
  const ids = U.sameSpotStops([
    { id: "a", lat: 40.10001, lng: -76.90001, address: "10 Example Ln, Sampletown, PA 17000" },
    { id: "d", lat: 40.10001, lng: -76.90001, address: "44 Other Rd, Sampletown, PA 17000" },
    { id: "b", lat: 40.2, lng: -76.8, address: "5 Twin Ct, Sampletown, PA" },
    { id: "b2", lat: 40.2, lng: -76.8, address: "5 Twin Ct., Sampletown PA" },
    { id: "c", lat: 40.3, lng: -76.7, address: "7 Lone Rd, Sampletown, PA" },
    { id: "n", address: "no map spot yet" },
  ]).sort();
  return [JSON.stringify(ids) === JSON.stringify(["a", "d"]), ids];
});

// ── Refresh vs. this phone's changes ────────────────────────────────────────
await check("K1 a refresh that left before a stop was finished on this phone doesn't put the old copy back; one that left after does", () => {
  S.__resetJobSync();
  const fetchLeft = Date.now() - 5000;
  S.noteJobEdit("j1");
  const later = Date.now() + 1000;
  return [S.keepLocalJob("j1", fetchLeft) === true && S.keepLocalJob("j1", later) === false && S.keepLocalJob("other", fetchLeft) === false];
});
await check("K2 while a save is on its way, every refresh keeps this phone's copy", async () => {
  S.__resetJobSync();
  let finish;
  const p = S.trackJobWrite("j2", new Promise(r => { finish = r; }));
  const during = S.keepLocalJob("j2", Date.now() + 60000) && S.pendingJobWrites() === 1;
  finish({ data: [{ id: "j2" }] }); await p;
  return [during && S.pendingJobWrites() === 0, { during, pending: S.pendingJobWrites() }];
});

// ── Stops left in a wrong state ─────────────────────────────────────────────
await check("H1 finish time saved but not marked done is found; done, cancelled and plain open stops are not", () => {
  const f = R.isFinishedButOpen;
  return [f({ status: "in_progress", completedAt: "2026-12-05T14:37:59Z" }) && f({ status: "scheduled", completedAt: "x" }) && !f({ status: "completed", completedAt: "x" }) && !f({ status: "in_progress" }) && !f({ status: "cancelled", completedAt: "x" })];
});
await check("H2 started on an earlier day and never finished is found; today's open stop and finished ones are not", () => {
  const s = R.isStuckStop;
  return [s({ status: "in_progress", scheduledDate: "2026-12-03" }, "2026-12-05") && !s({ status: "in_progress", scheduledDate: "2026-12-05" }, "2026-12-05") && !s({ status: "in_progress", scheduledDate: "2026-12-03", completedAt: "x" }, "2026-12-05") && !s({ status: "scheduled", scheduledDate: "2026-12-03" }, "2026-12-05")];
});
await check("H3 'Move to next route day': a weekly Thursday stop from Dec 3 moves to Thursday Dec 10 (not a past date, not another weekday)", () => {
  const d = R.nextRouteDay({ scheduledDate: "2026-12-03", isRecurring: true, recurringFreq: "weekly" }, "2026-12-05");
  const one = R.nextRouteDay({ scheduledDate: "2026-12-03", isRecurring: false }, "2026-12-05");
  return [d === "2026-12-10" && one === "2026-12-10", { d, one }];
});
await check("H4 repairing a finished stop only marks it done if the server still has it open with a finish time (two phones can't double-book)", async () => {
  calls.length = 0;
  globalThis.__dbAnswer = c => (c.ops.some(o => o[0] === "update") ? { data: [], error: null } : { data: [], error: null });
  const r = await R.repairFinishedStop({ id: "y1", status: "in_progress", completedAt: "x", isRecurring: true, recurringFreq: "weekly", scheduledDate: "2026-12-03", customerId: "c1" }, []);
  const upd = calls.find(c => c.ops.some(o => o[0] === "update"));
  const ops = upd ? upd.ops.map(o => o[0] + ":" + JSON.stringify(o.slice(1))) : [];
  const guarded = ops.some(o => o.startsWith("in:") && o.includes("in_progress")) && ops.some(o => o.startsWith("not:") && o.includes("completedAt"));
  const noInsert = !calls.some(c => c.ops.some(o => o[0] === "insert"));
  return [r === true && guarded && noInsert, ops];
});

// ── Numbers for quick dial ──────────────────────────────────────────────────
await check("P1 the number to call comes from any of the customer's phone fields, then the job; junk is skipped", () => {
  const p = P.customerPhone;
  const got = [p({ phone: "", mobile: "(555) 010-0102" }), p({ phone2: "555-010-0107" }), p(null, { phone: "555 010 0199" }), p({ phone: "n/a", cell: "5550100110" }), p({}, {})];
  return [JSON.stringify(got) === JSON.stringify(["(555) 010-0102", "555-010-0107", "555 010 0199", "5550100110", ""]) && P.telHref("(555) 010-0102") === "tel:5550100102", got];
});

// ── Saves made with no signal ───────────────────────────────────────────────
await check("N1 a save that never got an answer counts as 'no signal'; a refused save doesn't", () => {
  const n = O.isNetworkFailure;
  const got = [n({ error: { message: "TypeError: Failed to fetch" }, status: 0 }), n({ error: { message: "Job save timed out" } }), n({ error: { message: "Load failed" } }), n({ error: { message: "column \"x\" does not exist", code: "42703" }, status: 400 }), n({ error: { message: "permission denied" }, status: 401 })];
  return [JSON.stringify(got) === JSON.stringify([true, true, true, false, false]), got];
});
await check("N2 a finish kept on the phone shows on screen (and a later 'start' can't undo it) until it's sent", () => {
  store.clear(); S.__resetJobSync();
  O.queueJobPatch("f1", { status: "completed", completedAt: "2026-12-05T14:37:54Z", clockInAt: null });
  O.queueJobPatch("f1", { status: "in_progress", arrivedAt: 1 });
  const shown = O.withPendingPatches([{ id: "f1", status: "in_progress", completedAt: null, clockInAt: 5 }, { id: "f2", status: "scheduled" }]);
  return [shown[0].status === "completed" && !!shown[0].completedAt && shown[0].clockInAt === null && shown[1].status === "scheduled" && S.keepLocalJob("f1", Date.now() + 99999), shown];
});
await check("N3 sending kept saves: no signal keeps them, a sent one is cleared (and the phone's copy is released), a refused one is dropped", async () => {
  globalThis.__dbAnswer = () => Promise.reject(new TypeError("Failed to fetch"));
  const r1 = await O.flushJobOutbox();
  globalThis.__dbAnswer = c => ({ data: [{ id: (c.ops.find(o => o[0] === "eq") || [])[2] }], error: null });
  const r2 = await O.flushJobOutbox();
  O.queueJobPatch("bad", { notes: "x" });
  globalThis.__dbAnswer = () => ({ data: null, error: { message: "permission denied", code: "42501" }, status: 403 });
  const r3 = await O.flushJobOutbox();
  globalThis.__dbAnswer = () => ({ data: [], error: null });
  return [r1.sent === 0 && r1.left === 1 && r2.sent === 1 && r2.left === 0 && !S.keepLocalJob("f1", Date.now() + 99999) && r3.refused === 1 && r3.left === 0, { r1, r2, r3 }];
});

console.log(`\n${pass} passed, ${fail} failed${mods.length < 5 ? ` (helpers missing in ${libDir}: ${["utils", "jobSync", "stopRepair", "customerPhone", "jobOutbox"].filter(x => !mods.includes(x)).join(", ")})` : ""}`);
fs.rmSync(out, { force: true });
process.exit(fail ? 1 : 0);
