// Customer search + Inbox with a big account (1,300 customers, 1,200 text
// conversations), desktop + phone. Made-up demo data; Supabase and /api are
// mocked, nothing touches production. The mock caps every read at 1,000 rows
// like the real server.
//   - Customers page search finds a customer stored past row 1,000 with a
//     messy name ("Beverly/Wayne " + "Testerly"): by "wayne testerly", by
//     "testerly beverly", and by phone typed without punctuation
//   - top-bar search finds him and opens his file
//   - Inbox shows a conversation stored past row 1,000, previews the newest
//     message even when it was stored out of order, finds it by phone
//   - a new text arriving on the server shows in the list without a reload,
//     and the background checks don't re-download every conversation
//   node scripts/e2e/inbox-search.cjs http://127.0.0.1:5194
const OUT = require("path").join(require("os").tmpdir(), "crewboss-e2e"); require("fs").mkdirSync(OUT, { recursive: true });
const { chromium } = require("playwright-core");
const BASE = process.argv[2] || "http://127.0.0.1:5194";
const REF = "boaqaihymgmrhnjtiqrs", KEY = `sb-${REF}-auth-token`;
const b64u = o => Buffer.from(JSON.stringify(o)).toString("base64url");
const UID = "11111111-2222-4333-8444-555555555555"; const now = Math.floor(Date.now() / 1000);
const EMAIL = "owner@example.com";
const jwt = b64u({ alg: "HS256", typ: "JWT" }) + "." + b64u({ sub: UID, email: EMAIL, role: "authenticated", aud: "authenticated", exp: now + 3600, iat: now }) + ".sig";
const user = { id: UID, aud: "authenticated", role: "authenticated", email: EMAIL, app_metadata: { provider: "email" }, user_metadata: {} };
const session = { access_token: jwt, token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token: "r", user };
const owner = { id: "owner_" + EMAIL, role: "owner", owner_id: UID, user_id: UID, status: "active", email: EMAIL, firstName: "Demo", permissions: {} };
const hex = n => n.toString(16).padStart(12, "0");
const CAP = 1000;

const customers = Array.from({ length: 1300 }, (_, i) => ({ id: `c0000000-0000-4000-8000-${hex(i)}`, owner_id: UID, firstName: "Cust", lastName: String(i), phone: `555010${String(i).padStart(4, "0")}`, email: "", address: `${i} Sample St`, tags: [], totalSpent: 0, createdAt: "2026-01-01" }));
const TARGET = customers[1250];
Object.assign(TARGET, { firstName: "Beverly/Wayne ", lastName: "Testerly", phone: "(555) 019-0199" });

const T0 = Date.now() - 86400000;
const iso = ms => new Date(ms).toISOString();
const makeThreads = () => Array.from({ length: 1200 }, (_, i) => {
  const ts = T0 + i * 1000;
  return { id: `t${String(i).padStart(5, "0")}`, owner_id: UID, channel: "sms", contact_name: `Cust ${i}`, contact_phone: `+1555010${String(i).padStart(4, "0")}`, customer_id: customers[i]?.id || null, unread: false,
    messages: [{ id: `m${i}a`, dir: "out", body: `Hello ${i}`, ts }], last_message_at: ts, updated_at: iso(ts) };
});

function filterRows(rows, sp) {
  let out = rows;
  for (const [k, v] of sp.entries()) {
    if (["select", "order", "limit", "offset"].includes(k)) continue;
    const [op, ...rest] = v.split("."); const val = rest.join(".");
    if (op === "eq") out = out.filter(r => String(r[k]) === val);
    else if (op === "gte") out = out.filter(r => r[k] && Date.parse(r[k]) >= Date.parse(val));
    else if (op === "in") { const ids = val.replace(/^\(|\)$/g, "").split(",").map(s => s.replace(/^"|"$/g, "")); out = out.filter(r => ids.includes(String(r[k]))); }
  }
  return out;
}
function pick(rows, select) {
  if (!select || select === "*") return rows;
  const cols = select.split(",");
  return rows.map(r => Object.fromEntries(cols.map(c => [c, r[c]])));
}
function page(rows, req, sp) {
  let from = Number(sp.get("offset") || 0), to = from + CAP - 1;
  const range = req.headers()["range"]; if (range) { const m = range.match(/(\d+)-(\d+)/); if (m) { from = +m[1]; to = +m[2]; } }
  if (to - from + 1 > CAP) to = from + CAP - 1;
  return rows.slice(from, to + 1);
}

(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const results = {}; const errs = [];
  for (const [label, viewport, mobile] of [["desktop", { width: 1440, height: 900 }, false], ["phone", { width: 390, height: 844 }, true]]) {
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile });
    const threads = makeThreads();
    // Thread past row 1,000 for the target, newest of all, messages stored out of order.
    const tt = threads[1150];
    Object.assign(tt, { contact_name: "Beverly/Wayne Testerly", contact_phone: "+15550190199", customer_id: TARGET.id, unread: true,
      messages: [{ id: "x2", dir: "in", body: "See you Tuesday", ts: Date.now() - 60000 }, { id: "x1", dir: "out", body: "Older note", ts: Date.now() - 3600000 }],
      last_message_at: Date.now() - 60000, updated_at: iso(Date.now() - 60000) });
    let fullAllFetches = 0, fullRowFetches = 0;
    await ctx.route(new RegExp(REF + "\\.supabase\\.co"), async route => {
      const req = route.request(); const u = new URL(req.url()); const p = u.pathname; const accept = req.headers()["accept"] || "";
      const j = (b, s = 200) => route.fulfill({ status: s, contentType: "application/json", body: JSON.stringify(b) });
      if (p.startsWith("/auth/v1/token")) return j(session);
      if (p.startsWith("/auth/v1/user")) return j(user);
      if (p.startsWith("/realtime")) return route.abort();
      if (p.endsWith("/employees") && req.method() === "GET") return accept.includes("pgrst.object") ? j(owner) : j([owner]);
      if (p.endsWith("/customers") && req.method() === "GET") return j(JSON.parse(JSON.stringify(page(customers, req, u.searchParams))));
      if (p.endsWith("/inbox_threads") && req.method() === "GET") {
        const sel = u.searchParams.get("select") || "*";
        const rows = filterRows(threads, u.searchParams);
        if (sel === "*" || sel.includes("messages")) { fullRowFetches++; if (!u.searchParams.get("id")) fullAllFetches++; }
        const body = pick(page(rows, req, u.searchParams), sel);
        if (accept.includes("pgrst.object")) return body.length ? j(body[0]) : j({ code: "PGRST116" }, 406);
        return j(JSON.parse(JSON.stringify(body)));
      }
      if (p.endsWith("/inbox_threads") && req.method() === "PATCH") return j([{ id: "x" }]);
      if (accept.includes("pgrst.object")) return j({ code: "PGRST116" }, 406);
      return j([]);
    });
    await ctx.route("**/api/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await ctx.addInitScript(([k, v]) => { try { if (location.origin.startsWith("http") && !sessionStorage.getItem("seeded")) { localStorage.setItem(k, v); localStorage.setItem("smocks.lastOwnerSession", "1"); sessionStorage.setItem("seeded", "1"); } } catch {} }, [KEY, JSON.stringify(session)]);
    const pg = await ctx.newPage(); pg.on("pageerror", e => errs.push(label + ": " + e.message.slice(0, 160))); pg.on("dialog", d => d.accept());
    const dismiss = async () => { for (const t of ["Not now", "Skip", "Maybe later", "Skip setup", "Got it", "Dismiss", "Later"]) { const b = pg.locator(`.fixed.inset-0 button:has-text("${t}")`).first(); if (await b.isVisible().catch(() => false)) await b.click().catch(() => {}); } };
    const text = () => pg.evaluate(() => document.body.innerText);
    const r = {};

    // Customers page search.
    await pg.goto(BASE + "/#/customers"); await pg.waitForTimeout(8000); await dismiss();
    const box = pg.locator('input[placeholder="Search..."]').first();
    for (const [k, q] of [["byNameWords", "wayne testerly"], ["byReversedName", "testerly beverly"], ["byPhoneDigits", "5550190199"]]) {
      await box.fill(q); await pg.waitForTimeout(500);
      r["customers_" + k] = await pg.locator(`[data-customer-id="${TARGET.id}"]`).first().isVisible().catch(() => false);
    }
    await box.fill(""); await pg.waitForTimeout(300);

    // Top-bar search opens the customer.
    await pg.locator("[data-global-search]").first().click(); await pg.waitForTimeout(300);
    await pg.locator("[data-global-search-panel] input").fill("testerly wayne"); await pg.waitForTimeout(500);
    const hit = pg.locator("[data-global-search-panel] button", { hasText: "Testerly" }).first();
    r.topBar_found = await hit.isVisible().catch(() => false);
    await hit.click().catch(e => errs.push(label + " topbar click: " + e.message.slice(0, 80)));
    await pg.waitForTimeout(1200);
    r.topBar_opensCustomer = /Customer Details/.test(await text()) && /Testerly/.test(await text());
    await pg.screenshot({ path: `${OUT}/inbox-search-customer-${label}.png` });
    await pg.keyboard.press("Escape").catch(() => {}); await pg.waitForTimeout(300);

    // Inbox.
    await pg.goto(BASE + "/#/inbox"); await pg.waitForTimeout(6000); await dismiss();
    let t = await text();
    r.inbox_rowPast1000Shown = t.includes("Beverly/Wayne Testerly");
    r.inbox_previewIsNewest = t.includes("See you Tuesday");
    const ibox = pg.locator('input[placeholder="Search..."]').first();
    await ibox.fill("555-019-0199"); await pg.waitForTimeout(400);
    t = await text();
    r.inbox_searchByPhone = t.includes("Beverly/Wayne Testerly") && !t.includes("Cust 5\n");
    await ibox.fill(""); await pg.waitForTimeout(300);
    await pg.screenshot({ path: `${OUT}/inbox-search-inbox-${label}.png` });

    // A new text lands on the server (as the Twilio webhook would write it).
    const allBefore = fullAllFetches, rowsBefore = fullRowFetches;
    const target = threads.find(x => x.id === "t00700");
    target.messages = [...target.messages, { id: "new1", dir: "in", body: "Can you come Friday instead", ts: Date.now() }];
    target.last_message_at = Date.now(); target.updated_at = iso(Date.now()); target.unread = true;
    await pg.waitForTimeout(11000);
    t = await text();
    r.inbox_newTextShownWithoutReload = t.includes("Can you come Friday instead");
    r.inbox_noFullRedownload = fullAllFetches === allBefore && fullRowFetches - rowsBefore <= 2;
    r.overflow = await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    results[label] = r;
    await ctx.close();
  }
  console.log(JSON.stringify({ results, errs }, null, 1));
  const ok = Object.values(results).every(r => Object.entries(r).every(([k, v]) => k === "overflow" ? v === false : v === true)) && !errs.length;
  console.log(ok ? "PASS" : "FAIL");
  await browser.close();
  process.exit(ok ? 0 : 1);
})();
