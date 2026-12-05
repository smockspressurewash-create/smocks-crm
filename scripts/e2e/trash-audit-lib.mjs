// Shared bits for the trash can audit checks (scripts/e2e/trash-audit-*.mjs).
// Plain functions, no browser, nothing real contacted: the app's src/lib and
// the Cloudflare Functions are bundled with esbuild, with Supabase, Stripe,
// texting and Google swapped for small fakes. Synthetic data only.
//
//   node scripts/e2e/trash-audit-<name>.mjs          checks this working tree
//   node scripts/e2e/trash-audit-<name>.mjs --old    runs the same checks on
//        the code before the audit fixes (git merge-base with master, or
//        AUDIT_BASE=<commit>), to show which checks the old code fails.
import { build } from "esbuild";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const OLD = process.argv.includes("--old") || process.env.AUDIT_OLD === "1";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "trash-audit-"));
process.on("exit", () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });

// The source tree under test.
export const root = (() => {
  if (!OLD) return repo;
  const sh = { cwd: repo, stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" ? "bash" : "/bin/sh" };
  const base = process.env.AUDIT_BASE || execSync("git merge-base HEAD master", sh).toString().trim();
  const dir = path.join(tmp, "old");
  fs.mkdirSync(dir, { recursive: true });
  execSync(`git archive ${base} src functions | tar -x -C "${dir.split(path.sep).join("/")}"`, sh);
  console.log(`(old code: ${base.slice(0, 7)})`);
  return dir;
})();
export const exists = rel => fs.existsSync(path.join(root, rel));
export const readSrc = rel => fs.readFileSync(path.join(root, rel), "utf8");

// Module fakes: an import whose path ends with one of these names (from src/
// or functions/) is answered by globalThis.__fakes[name].
const FAKE_NAMES = ["supabase", "stripe", "messaging", "googleApi"];
const fakePlugin = {
  name: "audit-fakes",
  setup(b) {
    b.onResolve({ filter: new RegExp(`/(${FAKE_NAMES.join("|")})$`) }, a => {
      const name = a.path.split("/").pop();
      const from = a.importer.split(path.sep).join("/");
      return from.includes("/src/") ? { path: name, namespace: "audit-fake" } : null;
    });
    b.onLoad({ filter: /.*/, namespace: "audit-fake" }, a => ({
      loader: "js",
      contents: `const f = (globalThis.__fakes && globalThis.__fakes[${JSON.stringify(a.path)}]) || {};
        export default f;
        export const supabase = new Proxy({}, { get: (_, k) => (globalThis.__fakes.supabase || {})[k] });
        export const clearLocalAuthSession = () => {}; export const isPublicCustomerHash = () => false;
        export const getStoredGoogleConnection = () => null; export const setStoredGoogleToken = () => {}; export const fetchOwnerGoogleToken = async () => null;
        const call = (name) => (...a) => { const fn = ((globalThis.__fakes || {})[${JSON.stringify(a.path)}] || {})[name]; if (!fn) throw new Error("fake ${a.path}." + name + " not set"); return fn(...a); };
        export const chargeSavedPaymentMethod = call("chargeSavedPaymentMethod"); export const sendPaymentReceipt = call("sendPaymentReceipt"); export const matchStripeCards = call("matchStripeCards");
        export const twilioSend = call("twilioSend"); export const logOutboundSmsToInbox = call("logOutboundSmsToInbox"); export const sendEmail = call("sendEmail"); export const getFreshOwnerGoogleToken = call("getFreshOwnerGoogleToken");
        export const createGCalEvent = call("createGCalEvent"); export const deleteGCalEvent = call("deleteGCalEvent"); export const updateGCalEvent = call("updateGCalEvent"); export const listGCalEventsRange = call("listGCalEventsRange");`,
    }));
  },
};

let n = 0;
// The app's node_modules (a git worktree or the --old copy has none of its own).
const nodeModules = (() => {
  for (let d = repo, i = 0; i < 6; i++, d = path.dirname(d)) { const p = path.join(d, "node_modules"); if (fs.existsSync(path.join(p, "react"))) return p; }
  return null;
})();
// Bundles `entry` (TypeScript source text, imports relative to the tree root)
// and imports it.
export async function load(entry, platform = "browser") {
  const out = path.join(tmp, `b${++n}.mjs`);
  await build({
    stdin: { contents: entry, resolveDir: root, loader: "ts" }, bundle: true, format: "esm", platform, outfile: out, logLevel: "error",
    nodePaths: nodeModules ? [nodeModules] : [], jsx: "automatic",
    loader: Object.fromEntries([".css", ".png", ".svg", ".jpg", ".jpeg", ".gif", ".webp", ".mp3", ".woff", ".woff2"].map(x => [x, "empty"])),
    plugins: [fakePlugin], define: { "import.meta.env.VITE_SUPABASE_URL": '"https://x.supabase.co"', "import.meta.env.VITE_SUPABASE_ANON_KEY": '"anon"', "process.env.NODE_ENV": '"production"' },
  });
  return import(pathToFileURL(out).href);
}

// Fake browser bits.
const store = new Map();
globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k), clear: () => store.clear() };
globalThis.window = globalThis.window || { location: { hash: "", origin: "http://demo.local", pathname: "/" }, addEventListener() {}, confirm: () => true };
globalThis.__fakes = globalThis.__fakes || {};

// A fake Supabase client: every .from(table) chain is recorded and answered by
// `answer(chain)` (chain.table, chain.ops = [[op, ...args], ...]).
export function fakeSupabase(answer) {
  const calls = [];
  const from = table => {
    const c = { table, ops: [] };
    const api = new Proxy({}, { get: (_, op) => op === "then" ? (res, rej) => Promise.resolve(answer(c)).then(res, rej) : (...args) => { c.ops.push([op, ...args]); return api; } });
    calls.push(c);
    return api;
  };
  return { client: { from, auth: { getSession: async () => ({ data: { session: null } }) } }, calls };
}
export const opArgs = (c, op) => c.ops.filter(o => o[0] === op).map(o => o.slice(1));

// An in-memory Supabase: tables of rows with the usual filters, insert /
// update / delete, a select of some columns, single / maybeSingle. `t` holds
// the tables, `log` every write.
export function fakeTables(init = {}) {
  const t = Object.fromEntries(Object.entries(init).map(([k, rows]) => [k, rows.map(r => ({ ...r }))]));
  const log = [];
  const val = v => (v === undefined || v === null ? null : String(v));
  const FILTERS = new Set(["eq", "neq", "gt", "gte", "lt", "lte", "in", "is", "not"]);
  const matches = (r, ops) => ops.every(([op, ...a]) => {
    if (!FILTERS.has(op)) return true;
    const x = val(r[a[0]]);
    if (op === "eq") return x === val(a[1]);
    if (op === "neq") return x !== val(a[1]);
    if (op === "gt") return x !== null && x > String(a[1]);
    if (op === "gte") return x !== null && x >= String(a[1]);
    if (op === "lt") return x !== null && x < String(a[1]);
    if (op === "lte") return x !== null && x <= String(a[1]);
    if (op === "in") return a[1].map(String).includes(x);
    if (op === "is") return (r[a[0]] ?? null) === a[1];
    if (op === "not" && a[1] === "in") return !String(a[2]).replace(/[()]/g, "").split(",").includes(x);
    if (op === "not" && a[1] === "is") return (r[a[0]] ?? null) !== a[2];
    return true;
  });
  const { client } = fakeSupabase(c => {
    const rows = t[c.table] || (t[c.table] = []);
    const one = c.ops.some(o => o[0] === "single" || o[0] === "maybeSingle");
    const out = list => ({ data: one ? (list[0] ?? null) : list, error: null });
    const ins = opArgs(c, "insert")[0] || opArgs(c, "upsert")[0];
    if (ins) {
      const list = [].concat(ins[0]).map(x => ({ ...x }));
      rows.push(...list); log.push({ table: c.table, op: "insert", rows: list });
      return out(list.map(x => ({ id: x.id })));
    }
    const hit = rows.filter(r => matches(r, c.ops));
    const upd = opArgs(c, "update")[0];
    if (upd) {
      hit.forEach(r => Object.assign(r, upd[0])); log.push({ table: c.table, op: "update", ids: hit.map(r => r.id), patch: upd[0] });
      return out(hit.map(r => ({ id: r.id })));
    }
    if (c.ops.some(o => o[0] === "delete")) {
      t[c.table] = rows.filter(r => !hit.includes(r)); log.push({ table: c.table, op: "delete", ids: hit.map(r => r.id) });
      return out(hit.map(r => ({ id: r.id })));
    }
    const sel = opArgs(c, "select")[0]?.[0];
    const pick = r => (!sel || sel.trim() === "*") ? { ...r } : Object.fromEntries(sel.split(",").map(k => k.trim()).filter(k => k in r).map(k => [k, r[k]]));
    return out(hit.map(pick));
  });
  return { client, t, log };
}

// A fixed clock: new Date() / Date.now() return `iso` (an instant).
const RealDate = Date;
export function setClock(iso) {
  const t = new RealDate(iso).getTime();
  class FakeDate extends RealDate {
    constructor(...a) { if (a.length === 0) super(t); else super(...a); }
    static now() { return t; }
  }
  globalThis.Date = FakeDate;
}
export const realClock = () => { globalThis.Date = RealDate; };

let pass = 0, fail = 0;
export const results = [];
export function check(id, name, ok, evidence) {
  ok ? pass++ : fail++;
  results.push({ id, name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${id} ${name}${ok || evidence === undefined ? "" : "\n     " + JSON.stringify(evidence).slice(0, 700)}`);
}
export const skip = (id, name, why) => console.log(`n/a  ${id} ${name} (${why})`);
export function done() {
  console.log(`\n${pass}/${pass + fail} passed${OLD ? " (old code)" : ""}`);
  process.exit(fail ? 1 : 0);
}
