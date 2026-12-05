// node scripts/e2e/scheduler-budget.mjs — /api/check-reminders against a fake
// Supabase and a fake Twilio (nothing real is contacted, demo data only):
//   - 60 trash can stops due today; Cloudflare's 50-requests-per-call limit
//     is enforced by the fake fetch (it throws "Too many subrequests", like
//     Cloudflare does)
//   - the OLD code (git HEAD) is run first to show the failure: it throws,
//     which Cloudflare reports as "HTTP 500, error code: 1101"
//   - the new code answers 200 every run, never goes over its 45-request
//     budget, sends part of the list per run, and the next run(s) finish the
//     rest; every customer gets exactly one text, no claim is left stuck
//   - with migration 0113's batch Inbox function, 2 runs send all 60; without
//     it, the per-text Inbox fallback still finishes, just in more runs
//   - a quiet run afterwards sends nothing more
import { build } from "esbuild";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sched-budget-"));
const bundle = async (apiDir, name) => {
  const out = path.join(tmp, name + ".mjs");
  await build({ entryPoints: [path.join(apiDir, "check-reminders.ts")], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
  return import(pathToFileURL(out).href);
};

let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failures++; };

// ── Demo data ────────────────────────────────────────────────────────────
const OWNER = "owner-demo";
// A time zone where it's now between 8am and 4pm, so only the day-of pass runs.
const tzNow = tz => {
  const p = {}; for (const x of new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date())) p[x.type] = x.value;
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
};
const TZ = Array.from({ length: 27 }, (_, i) => `Etc/GMT${i - 14 < 0 ? "" : "+"}${i - 14}`.replace("+-", "-")).find(z => { try { const h = tzNow(z).hour; return h >= 8 && h <= 15; } catch { return false; } });
const TODAY = tzNow(TZ).day;
const N = 60;
const customers = Array.from({ length: N }, (_, i) => ({ id: `cust-${i + 1}`, owner_id: OWNER, firstName: `Demo${i + 1}`, lastName: "Customer", phone: `717555${String(1000 + i).padStart(4, "0")}`, smsOptOut: false, isTestClient: false }));
const jobs = customers.map((c, i) => ({ id: `job-${i + 1}`, owner_id: OWNER, customerId: c.id, serviceCategory: "trash_can", status: "scheduled", scheduledDate: TODAY, isRecurring: true, recurringFreq: "monthly", commLog: [] }));

// ── Fake Supabase + Twilio, with Cloudflare's per-call request limit ─────
let records, texts, inboxCopies, batchFnExists, calls, hardLimit;
const reset = withBatchFn => { records = new Map(); texts = []; inboxCopies = 0; batchFnExists = withBatchFn; };
const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const recKey = r => `${r.owner_id}|${r.kind}|${r.id}`;
const param = (u, k) => u.searchParams.get(k);
const eqv = (u, k) => (param(u, k) || "").replace(/^eq\./, "");
const inList = v => decodeURIComponent((v || "").replace(/^in\.\(/, "").replace(/\)$/, "")).split(",").map(decodeURIComponent);
globalThis.fetch = async (url, init = {}) => {
  calls++;
  if (calls > hardLimit) throw new Error("Too many subrequests.");
  const u = new URL(String(url));
  const m = (init.method || "GET").toUpperCase();
  const body = typeof init.body === "string" && init.body.startsWith("[") || typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : null;
  if (u.hostname === "api.twilio.com") {
    const to = new URLSearchParams(init.body).get("To");
    texts.push(to);
    return j({ sid: "SM" + texts.length }, 201);
  }
  if (!u.hostname.endsWith("supabase.co")) return j([]); // model providers etc.: nothing real
  const table = u.pathname.replace("/rest/v1/", "");
  if (table === "rpc/find_or_create_inbox_thread") { inboxCopies++; return j("thread-1"); }
  if (table === "rpc/log_sms_batch_to_inbox") { if (!batchFnExists) return j({ code: "PGRST202", message: "Could not find the function" }, 404); inboxCopies += body.p_items.length; return j(body.p_items.length); }
  if (table === "alfred_reminders") return j([]);
  if (table === "app_settings") return j([{ data: { timeZone: TZ, companyName: "Demo Cans Co" } }]);
  if (table === "owner_secrets") return j([{ twilio_account_sid: "ACdemo", twilio_auth_token: "demo-token", twilio_from_number: "+17175550000", model_keys: null }]);
  if (table === "customers") { const ids = new Set(inList(param(u, "id"))); return j(customers.filter(c => ids.has(c.id))); }
  if (table === "jobs") {
    const status = param(u, "status") || "";
    if (status === "in.(scheduled,in_progress)") return j(jobs);
    if (status === "eq.scheduled") { const lt = (param(u, "scheduledDate") || "").replace(/^lt\./, ""); return j(jobs.filter(x => x.isRecurring && (!lt || x.scheduledDate < lt))); }
    return j([]); // completed / cancelled
  }
  if (table === "owner_records") {
    if (m === "GET") {
      const kind = eqv(u, "kind"), owner = eqv(u, "owner_id"), like = param(u, "id");
      let rows = [...records.values()].filter(r => (!kind || r.kind === kind) && (!owner || r.owner_id === owner));
      if (like && like.startsWith("like.")) { const suffix = decodeURIComponent(like.slice(5)).replace(/^\*/, ""); rows = rows.filter(r => r.id.endsWith(suffix)); }
      return j(rows.map(r => ({ owner_id: r.owner_id, id: r.id, data: r.data })));
    }
    if (m === "POST") {
      const rows = Array.isArray(body) ? body : [body];
      const prefer = (init.headers && init.headers.Prefer) || "";
      const inserted = [];
      for (const r of rows) {
        const k = recKey(r);
        if (records.has(k) && prefer.includes("ignore-duplicates")) continue;
        records.set(k, { ...r }); inserted.push(r);
      }
      return prefer.includes("return=representation") ? j(inserted, 201) : new Response(null, { status: 201 });
    }
    if (m === "DELETE") {
      const ids = new Set(inList(param(u, "id")));
      for (const [k, r] of records) if (r.owner_id === eqv(u, "owner_id") && r.kind === eqv(u, "kind") && ids.has(r.id)) records.delete(k);
      return new Response(null, { status: 204 });
    }
  }
  return j([]);
};

const invoke = async (mod, label) => {
  calls = 0; hardLimit = 50;
  const bg = [];
  const req = new Request("https://demo.example/api/check-reminders");
  try {
    const res = await mod.onRequest({ request: req, env: { SUPABASE_SERVICE_ROLE_KEY: "demo-service-key" }, waitUntil: p => bg.push(p) });
    await Promise.allSettled(bg);
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body, calls, threw: null };
  } catch (e) {
    await Promise.allSettled(bg);
    return { status: 1101, body: null, calls, threw: String(e?.message || e), label };
  }
};

console.log(`Demo time zone ${TZ}, local day ${TODAY}, ${N} trash stops due today.\n`);

// ── 1. The old code (git HEAD) reproduces the failure ─────────────────────
try {
  const oldDir = path.join(tmp, "old");
  fs.mkdirSync(oldDir, { recursive: true });
  execSync(`git archive HEAD functions/api | tar -x -C "${oldDir.split(path.sep).join("/")}"`, { cwd: repo, stdio: ["ignore", "ignore", "pipe"], shell: process.platform === "win32" ? "bash" : "/bin/sh" });
  const oldMod = await bundle(path.join(oldDir, "functions/api"), "old");
  reset(false);
  const r = await invoke(oldMod, "old");
  const sentOld = new Set(texts).size;
  const stuck = [...records.values()].filter(x => x.data?.status === "sending").length;
  console.log(`old code: ${r.threw ? `threw "${r.threw}" (Cloudflare answers HTTP 500, error code 1101)` : `HTTP ${r.status}`} after ${r.calls} requests; ${sentOld} texts sent; ${stuck} claim(s) stuck "sending"`);
  check(!!r.threw, "old code throws on a busy morning (reproduces 1101)");
} catch (e) {
  console.log(`(skipped old-code comparison: ${String(e?.message || e).split("\n")[0]})`);
}

// ── 2. New code ───────────────────────────────────────────────────────────
for (const withBatchFn of [true, false]) {
  // Fresh copy each time (a new Cloudflare worker): it hasn't checked for the batch function yet.
  const mod = await bundle(path.join(repo, "functions/api"), `new-${withBatchFn}`);
  console.log(`\n-- new code, ${withBatchFn ? "with" : "WITHOUT"} migration 0113's batch Inbox function --`);
  reset(withBatchFn);
  const runs = [];
  for (let i = 0; i < 8; i++) {
    const r = await invoke(mod, "new");
    runs.push(r);
    const td = r.body?.trashDay || {};
    console.log(`run ${i + 1}: HTTP ${r.status}${r.threw ? ` threw ${r.threw}` : ""}, requests ${r.body?.requests?.used}/${r.body?.requests?.limit} (all incl. background: ${r.calls}), texts sent ${td.sent}, left ${td.left}, ok ${r.body?.ok}`);
    if (td.left === 0 && (td.sent ?? 0) === 0 && i > 0) break;
  }
  check(runs.every(r => r.status === 200 && !r.threw), "every run answers HTTP 200");
  check(runs.every(r => (r.body?.requests?.used ?? 99) <= 45), "every run stays within the 45-request budget");
  check(runs.every(r => r.calls <= 50), "no run reaches Cloudflare's 50-request limit (background model watch included)");
  check(runs.every(r => r.body?.ok === true && Object.values(r.body?.stages || {}).every(s => s.ok)), "every stage reports ok");
  const unique = new Set(texts);
  check(texts.length === N && unique.size === N, `all ${N} customers texted exactly once (${texts.length} texts, ${unique.size} unique)`);
  check(inboxCopies === N, `every sent text copied to the Inbox once (${inboxCopies})`);
  const doneIn = runs.findIndex(r => (r.body?.trashDay?.left ?? 1) === 0) + 1;
  if (withBatchFn) check(doneIn === 2 && (runs[0].body?.trashDay?.sent ?? 0) > 0, `the second run finishes the rest (first run sent ${runs[0].body?.trashDay?.sent}, done after run ${doneIn})`);
  else check(doneIn > 0, `finishes without the batch function too (done after run ${doneIn})`);
  const claims = [...records.values()].filter(r => r.kind === "trash_day_text");
  check(claims.length === N && claims.every(r => r.data?.status === "sent"), `every texted stop is marked sent (${claims.filter(r => r.data?.status === "sent").length}/${N}), none stuck "sending"`);
  const last = runs[runs.length - 1];
  check((last.body?.trashDay?.sent ?? -1) === 0, "a further run sends nothing more");
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
