// Campaigns: tap a saved campaign to edit when it goes out, who it goes to, the message.
// Supabase and /api are mocked.
//   node scripts/e2e/campaign-edit.cjs http://127.0.0.1:5193

const OUT = require("path").join(require("os").tmpdir(), "crewboss-e2e"); require("fs").mkdirSync(OUT, { recursive: true });
const { chromium } = require("playwright-core");
const BASE = process.argv[2] || "http://127.0.0.1:5193";
const REF = "boaqaihymgmrhnjtiqrs", KEY = `sb-${REF}-auth-token`;
const b64u = o => Buffer.from(JSON.stringify(o)).toString("base64url");
const UID = "11111111-2222-4333-8444-555555555555"; const now = Math.floor(Date.now() / 1000);
const EMAIL = "owner@example.com";
const jwt = b64u({ alg: "HS256", typ: "JWT" }) + "." + b64u({ sub: UID, email: EMAIL, role: "authenticated", aud: "authenticated", exp: now + 3600, iat: now }) + ".sig";
const user = { id: UID, aud: "authenticated", role: "authenticated", email: EMAIL, app_metadata: { provider: "email" }, user_metadata: {} };
const session = { access_token: jwt, token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token: "r", user };
const d = new Date(); const TODAY = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const OWNER0 = { id: "owner_" + EMAIL, role: "owner", owner_id: UID, user_id: UID, status: "active", email: EMAIL, firstName: "Will", lastName: "Smock", permissions: {}, dayClockInAt: null };
const CUSTS0 = [
  { id: "c0000000-0000-4000-8000-000000000001", owner_id: UID, firstName: "Jane", lastName: "Doe", phone: "(717) 555-0100", email: "jane@example.com", address: "412 Oak Ridge Ln, York, PA", tags: ["VIP"], totalSpent: 450, createdAt: "2026-01-02" },
  { id: "c0000000-0000-4000-8000-000000000002", owner_id: UID, firstName: "Bob", lastName: "Smith", phone: "(717) 555-0199", email: "", address: "9 Main St, Hanover, PA", tags: [], totalSpent: 0, createdAt: "2026-02-02" },
  { id: "c0000000-0000-4000-8000-000000000003", owner_id: UID, firstName: "Imported", lastName: "Lead1", phone: "", email: "", tags: [], totalSpent: 0, createdAt: "2026-10-20", pipelineStage: "lead" },
  { id: "c0000000-0000-4000-8000-000000000004", owner_id: UID, firstName: "Imported", lastName: "Lead2", phone: "", email: "", tags: [], totalSpent: 0, createdAt: "2026-10-20", pipelineStage: "lead" },
];
const JOBS0 = [
  { id: "a0000000-0000-4000-8000-000000000001", owner_id: UID, customerId: CUSTS0[0].id, address: CUSTS0[0].address, status: "scheduled", scheduledDate: TODAY, amount: 300, crew: [OWNER0.id], checklist: [{ label: "Pre-rinse plants", done: false }, { label: "Take before photos", done: false }], createdAt: "2026-10-01" },
  { id: "a0000000-0000-4000-8000-000000000002", owner_id: UID, customerId: CUSTS0[1].id, address: CUSTS0[1].address, status: "scheduled", scheduledDate: TODAY, amount: 180, crew: [], checklist: [{ label: "SECRET-CHECKLIST-LINE", done: false }], createdAt: "2026-10-01" },
];
const THREADS0 = [{ id: "t1", owner_id: UID, channel: "sms", contact_phone: "+17175550100", contact_name: "Jane Doe", customer_id: CUSTS0[0].id, messages: [{ id: "m1", dir: "in", body: "Hi, what time tomorrow?", ts: Date.now() - 60000 }], unread: false, updated_at: new Date().toISOString() }];


const SEND = new Date(Date.now() + 3 * 86400e3); const pad = n => String(n).padStart(2, "0");
const SEND_DATE = `${SEND.getFullYear()}-${pad(SEND.getMonth() + 1)}-${pad(SEND.getDate())}`;
const CAMP = { id: "e0000000-0000-4000-8000-000000000001", name: "Spring blast", ch: "sms", body: "Hi {{first_name}} spring deal", matches: [CUSTS0[0].id], recipientCount: 1, sendAt: SEND_DATE + "T09:00", status: "scheduled", createdAt: "2026-12-01" };
const SENT = { id: "e0000000-0000-4000-8000-000000000002", name: "Old blast", ch: "sms", body: "Old one", matches: [CUSTS0[0].id], recipientCount: 1, status: "sent", sentCount: 1, createdAt: "2026-11-01" };
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const errs = []; const results = {};
  for (const [label, viewport, mobile] of [["desktop", { width: 1440, height: 900 }, false], ["phone", { width: 390, height: 844 }, true]]) {
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile });
    const writes = [];
    await ctx.route(new RegExp(REF + "\.supabase\.co"), async route => {
      const req = route.request(); const u = new URL(req.url()); const p = u.pathname; const accept = req.headers()["accept"] || "";
      const j = (b, s = 200) => route.fulfill({ status: s, contentType: "application/json", body: JSON.stringify(b) });
      if (p.startsWith("/auth/v1/token")) return j(session);
      if (p.startsWith("/auth/v1/user")) return j(user);
      if (p.startsWith("/realtime")) return route.abort();
      if (req.method() !== "GET") { writes.push({ p, body: req.postData() || "" }); return j([{ id: "x" }], 201); }
      if (p.endsWith("/employees")) return accept.includes("pgrst.object") ? j(OWNER0) : j([OWNER0]);
      if (p.endsWith("/customers")) return j(CUSTS0);
      if (p.endsWith("/owner_records") && u.search.includes("campaigns")) return j([CAMP, SENT].map(c => ({ id: c.id, data: c, deleted_at: null, updated_at: new Date().toISOString() })));
      if (accept.includes("pgrst.object")) return j({ code: "PGRST116" }, 406);
      return j([]);
    });
    await ctx.route("**/api/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await ctx.addInitScript(([k, v]) => { try { if (!sessionStorage.getItem("seeded")) { localStorage.setItem(k, v); localStorage.setItem("smocks.lastOwnerSession", "1"); sessionStorage.setItem("seeded", "1"); } } catch {} }, [KEY, JSON.stringify(session)]);
    const page = await ctx.newPage(); page.on("pageerror", e => errs.push(label + ": " + e.message.slice(0, 160))); page.on("dialog", dl => dl.accept());
    const dismiss = async () => { for (const t of ["Not now", "Skip", "Maybe later", "Skip setup", "Got it", "Dismiss", "Later"]) { const b = page.locator(`.fixed.inset-0 button:has-text("${t}")`).first(); if (await b.isVisible().catch(() => false)) { await b.click().catch(() => {}); await page.waitForTimeout(300); } } };
    const r = {};
    await page.goto(BASE + "/#/campaigns"); await page.waitForTimeout(7000); await dismiss();
    await page.locator('button:has-text("Campaigns (")').first().click(); await page.waitForTimeout(800);
    r.listShowsTapToEdit = await page.locator('text=Tap to edit').first().isVisible().catch(() => false);
    r.sentShowsCopy = await page.locator('text=Tap to copy').first().isVisible().catch(() => false);
    await page.locator('text=Spring blast').first().click(); await page.waitForTimeout(800);
    r.modalOpen = await page.locator('text=Edit campaign').first().isVisible().catch(() => false);
    r.datePrefilled = (await page.locator('input[type="date"]').last().inputValue()) === SEND_DATE;
    r.oneChecked = (await page.locator('input[type="checkbox"]:checked').count()) === 1;
    await page.screenshot({ path: `${OUT}/campaign-edit-${label}.png` });
    await page.locator('label:has-text("Bob Smith")').click();
    await page.locator('textarea:visible').last().fill("Hi {{first_name}} NEW TEXT");
    await page.locator('input[type="time"]:visible').last().fill("14:30");
    await page.locator('button:has-text("Save changes")').click(); await page.waitForTimeout(3500);
    const t = await page.evaluate(() => document.body.innerText);
    r.cardUpdated = /NEW TEXT/.test(t) && /Goes out/.test(t);
    const w = writes.filter(x => x.p.endsWith("/owner_records")).map(x => x.body).join("\n");
    r.synced = /NEW TEXT/.test(w) && w.includes(CUSTS0[1].id) && w.includes(SEND_DATE + "T14:30");
    await page.screenshot({ path: `${OUT}/campaign-list-${label}.png`, fullPage: true });
    results[label] = r; await ctx.close();
  }
  await browser.close();
  console.log(JSON.stringify({ results, errs }, null, 1)); console.log("shots:", OUT);
})();
