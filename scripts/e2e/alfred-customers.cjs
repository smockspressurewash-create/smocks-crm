// Settings → "Alfred for customers" panel, phone (390px) + desktop.
// Demo customers only; Supabase and /api are mocked — nothing touches
// production data.
//   - master switch turns Alfred on for every customer (bulk write with
//     owner_id filter, rows checked) and the count shows
//   - "Trash can customers only" turns off the cleaning-only ones
//   - a permission change ("Move a visit" → On its own) is saved to settings
//     and its plain-English line changes
//   - pick-one-by-one list toggles a single customer
//   - master off saves enabled:false without touching customers
// Saves phone screenshots to docs/screenshots/will-guide/ when SHOTS=1.
//   node scripts/e2e/alfred-customers.cjs http://127.0.0.1:5193
const path = require("path"); const fs = require("fs"); const os = require("os");
const OUT = path.join(os.tmpdir(), "crewboss-e2e"); fs.mkdirSync(OUT, { recursive: true });
const GUIDE = path.join(__dirname, "..", "..", "docs", "screenshots", "will-guide");
const { chromium } = require("playwright-core");
const BASE = process.argv[2] || "http://127.0.0.1:5193";
const REF = "boaqaihymgmrhnjtiqrs", KEY = `sb-${REF}-auth-token`;
const b64u = o => Buffer.from(JSON.stringify(o)).toString("base64url");
const UID = "11111111-2222-4333-8444-555555555555"; const now = Math.floor(Date.now() / 1000);
const EMAIL = "owner@example.com";
const jwt = b64u({ alg: "HS256", typ: "JWT" }) + "." + b64u({ sub: UID, email: EMAIL, role: "authenticated", aud: "authenticated", exp: now + 3600, iat: now }) + ".sig";
const user = { id: UID, aud: "authenticated", role: "authenticated", email: EMAIL, app_metadata: { provider: "email" }, user_metadata: {} };
const session = { access_token: jwt, token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token: "r", user };
const owner = { id: "owner_" + EMAIL, role: "owner", owner_id: UID, user_id: UID, status: "active", email: EMAIL, firstName: "Will", permissions: {} };
const baseSettings = { modelKeys: { claude: "••••••••" }, modelPriority: ["claude"], activeModel: "claude", setupComplete: true, onboardingComplete: true, companyName: "Demo Cleaning Co", twilioFrom: "+15555550100", myPhone: "+15555550101" };

// Made-up demo customers: 6 trash can, 4 cleaning, 2 both.
const NAMES = ["Avery Demo", "Blake Sample", "Casey Example", "Dana Test", "Emery Mock", "Finley Fake", "Gray Placeholder", "Harper Pretend", "Indy Sample", "Jordan Demo", "Kai Example", "Logan Test"];
const customers = NAMES.map((n, i) => ({ id: `c0000000-0000-4000-8000-${String(i).padStart(12, "0")}`, owner_id: UID, firstName: n.split(" ")[0], lastName: n.split(" ")[1], phone: `555555${String(1000 + i)}`, email: "", address: `${100 + i} Demo St`, tags: [], totalSpent: 0, createdAt: "2026-01-01", alfredAutoRespond: false }));
const ymd = d => d.toISOString().slice(0, 10);
const soon = ymd(new Date(Date.now() + 3 * 864e5));
const jobs = [];
customers.forEach((c, i) => {
  if (i < 6 || i >= 10) jobs.push({ id: `j-t-${i}`, owner_id: UID, customerId: c.id, title: "Trash can cleaning", serviceCategory: "trash_can", status: "scheduled", scheduledDate: soon, isRecurring: true, recurringMode: "weeks", recurringInterval: 4 });
  if (i >= 6) jobs.push({ id: `j-w-${i}`, owner_id: UID, customerId: c.id, title: "House wash", serviceCategory: "wash", status: "scheduled", scheduledDate: soon });
});

(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const all = {}; const errs = [];
  for (const [label, viewport, mobile] of [["phone", { width: 390, height: 844 }, true], ["desktop", { width: 1440, height: 900 }, false]]) {
    const db = { customers: JSON.parse(JSON.stringify(customers)), settings: JSON.parse(JSON.stringify(baseSettings)) };
    const writes = [];
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
    await ctx.route(new RegExp(REF + "\\.supabase\\.co"), async route => {
      const req = route.request(); const u = new URL(req.url()); const p = u.pathname; const accept = req.headers()["accept"] || ""; const m = req.method();
      const j = (b, s = 200) => route.fulfill({ status: s, contentType: "application/json", body: JSON.stringify(b) });
      if (p.startsWith("/auth/v1/token")) return j(session);
      if (p.startsWith("/auth/v1/user")) return j(user);
      if (p.startsWith("/realtime")) return route.abort();
      if (p.endsWith("/rpc/alfred_new_customer_default_installed")) return j(true);
      if (p.endsWith("/employees") && m === "GET") return accept.includes("pgrst.object") ? j(owner) : j([owner]);
      if (p.endsWith("/app_settings") && m === "GET") return accept.includes("pgrst.object") ? j({ data: db.settings }) : j([{ data: db.settings }]);
      if (p.endsWith("/app_settings") && (m === "POST" || m === "PATCH")) { try { const b = JSON.parse(req.postData() || "{}"); const row = Array.isArray(b) ? b[0] : b; if (row?.data) db.settings = row.data; } catch {} return j([{ owner_id: UID }]); }
      if (p.endsWith("/customers") && m === "GET") {
        const off = Number(u.searchParams.get("offset") || 0); const range = req.headers()["range"]; let from = off, to = off + 999;
        if (range) { const mm = range.match(/(\d+)-(\d+)/); if (mm) { from = +mm[1]; to = +mm[2]; } }
        return j(JSON.parse(JSON.stringify(db.customers.slice(from, to + 1))));
      }
      if (p.endsWith("/customers") && m === "PATCH") {
        const ids = (u.searchParams.get("id") || "").replace(/^in\.\(|\)$/g, "").split(",").map(s => s.replace(/"/g, "")).filter(Boolean);
        const ownerOk = u.searchParams.get("owner_id") === "eq." + UID;
        const body = JSON.parse(req.postData() || "{}");
        writes.push({ ids, ownerOk, body });
        const hit = ownerOk ? db.customers.filter(c => ids.includes(c.id)) : [];
        hit.forEach(c => Object.assign(c, body));
        return j(hit.map(c => ({ id: c.id })));
      }
      if (p.endsWith("/jobs") && m === "GET") return j(JSON.parse(JSON.stringify(jobs)));
      if (accept.includes("pgrst.object")) return j({ code: "PGRST116" }, 406);
      return j([]);
    });
    await ctx.route("**/api/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await ctx.addInitScript(([k, v]) => { try { if (location.origin.startsWith("http") && !sessionStorage.getItem("seeded")) { localStorage.clear(); localStorage.setItem(k, v); localStorage.setItem("smocks.lastOwnerSession", "1"); sessionStorage.setItem("seeded", "1"); } } catch {} }, [KEY, JSON.stringify(session)]);
    const page = await ctx.newPage(); page.on("pageerror", e => errs.push(label + ": " + e.message.slice(0, 160)));
    await page.goto(BASE + "/#/dashboard"); await page.waitForTimeout(8000);
    for (const t of ["Not now", "Skip", "Maybe later", "Skip setup", "Got it", "Dismiss", "Later"]) { const b = page.locator(`.fixed.inset-0 button:has-text("${t}")`).first(); if (await b.isVisible().catch(() => false)) await b.click().catch(() => {}); }
    const r = {};
    if (process.env.PROBE) { await page.screenshot({ path: path.join(OUT, "probe-" + label + ".png") }); console.log(label, JSON.stringify(await page.evaluate(() => [...document.querySelectorAll("button")].filter(b => { const q = b.getBoundingClientRect(); return q.width && q.top < 120 && q.left >= 0 && q.right <= innerWidth; }).map(b => (b.getAttribute("aria-label") || "") + "|" + (b.getAttribute("title") || "") + "|" + b.innerText.slice(0, 20) + "|" + Math.round(b.getBoundingClientRect().left))))); await ctx.close(); continue; }
    // Open Settings the way Will would: the round profile button at the top
    // right → Settings.
    const profileBtn = page.locator('button[title="Account"]:visible').first();
    if (await profileBtn.isVisible().catch(() => false)) { await profileBtn.click(); await page.waitForTimeout(400); }
    const btns = page.locator('button', { hasText: /^\s*Settings\s*$/ });
    let settingsBtn = null;
    for (let i = 0; i < await btns.count(); i++) { const bb = await btns.nth(i).boundingBox(); if (bb && bb.x >= 0 && bb.x + bb.width <= viewport.width && bb.y >= 0 && bb.y < viewport.height) { settingsBtn = btns.nth(i); break; } }
    await settingsBtn.click(); await page.waitForTimeout(1000);
    if (label === "phone" && process.env.SHOTS) await page.screenshot({ path: path.join(GUIDE, "30-phone-settings-alfred-for-customers-tab.png") });
    await page.locator('button', { hasText: "Alfred for customers" }).first().click(); await page.waitForTimeout(800);
    const panel = page.locator('[data-testid="alfred-customers-panel"]');
    r.panelShows = await panel.isVisible();
    r.startsOff = /Off\. Customer texts wait/.test(await panel.innerText());
    if (label === "phone" && process.env.SHOTS) await page.screenshot({ path: path.join(GUIDE, "31-phone-alfred-customers-off.png") });

    // Master switch on → every customer.
    await page.locator('button[role="switch"][aria-label="Let Alfred answer customer texts"]').click(); await page.waitForTimeout(1500);
    const t1 = await panel.innerText();
    r.allOnMessage = /Alfred now answers 12 customers/.test(t1);
    r.allOnInDb = db.customers.every(c => c.alfredAutoRespond === true);
    r.writesOwnerScoped = writes.length > 0 && writes.every(w => w.ownerOk);
    if (label === "phone" && process.env.SHOTS) await page.screenshot({ path: path.join(GUIDE, "32-phone-alfred-customers-all-on.png") });

    // Trash can customers only → the 4 cleaning-only turn off.
    await page.locator('button', { hasText: "Trash can customers only" }).click(); await page.waitForTimeout(1500);
    r.trashOnly = db.customers.filter(c => c.alfredAutoRespond).length === 8 && !db.customers[6].alfredAutoRespond && db.customers[10].alfredAutoRespond;
    r.trashMessage = /Alfred now answers 8 customers/.test(await panel.innerText());

    // Permission: Move a visit → On its own.
    const resGroup = page.locator('[role="radiogroup"][aria-label="Move a visit to another day"]');
    await resGroup.scrollIntoViewIfNeeded();
    await resGroup.locator('button', { hasText: "On its own" }).click(); await page.waitForTimeout(400);
    r.summaryChanged = /moves the visit right away/.test(await panel.innerText());
    // Pricing off.
    await page.locator('button[role="switch"][aria-label="Answer pricing questions"]').click(); await page.waitForTimeout(300);
    r.pricingOffText = /won't talk prices/.test(await panel.innerText());
    if (label === "phone" && process.env.SHOTS) {
      await page.locator('[role="radiogroup"][aria-label="Move a visit to another day"]').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(GUIDE, "33-phone-alfred-customers-permissions.png") });
      await page.locator('text=Always, no matter what').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(GUIDE, "34-phone-alfred-customers-rules.png") });
    }
    await page.locator('button[role="switch"][aria-label="Answer pricing questions"]').click(); await page.waitForTimeout(300);

    // Pick one by one: turn Dana (cleaning? no — index 3, trash) off.
    await page.locator('button', { hasText: "Pick customers one by one" }).scrollIntoViewIfNeeded();
    await page.locator('button', { hasText: "Pick customers one by one" }).click(); await page.waitForTimeout(500);
    await page.locator('input[placeholder="Search name, phone or address"]').fill("dana"); await page.waitForTimeout(300);
    await panel.locator('label', { hasText: "Dana Test" }).locator('input[type="checkbox"]').click(); await page.waitForTimeout(800);
    r.pickOne = db.customers[3].alfredAutoRespond === false && db.customers.filter(c => c.alfredAutoRespond).length === 7;
    if (label === "phone" && process.env.SHOTS) { await page.locator('input[placeholder="Search name, phone or address"]').fill(""); await page.waitForTimeout(300); await page.locator('input[placeholder="Search name, phone or address"]').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(GUIDE, "35-phone-alfred-customers-pick.png") }); }

    // New customers default on.
    await page.locator('button[role="switch"][aria-label="New customers start with Alfred on"]').click(); await page.waitForTimeout(300);

    // Master off: settings only, customers untouched.
    const before = writes.length;
    await page.locator('button[role="switch"][aria-label="Let Alfred answer customer texts"]').scrollIntoViewIfNeeded();
    await page.locator('button[role="switch"][aria-label="Let Alfred answer customer texts"]').click(); await page.waitForTimeout(500);
    r.masterOffNoWrites = writes.length === before && /Off\. Alfred won't answer any customer texts/.test(await panel.innerText());

    // Settings reach the server (debounced save) with the right shape.
    await page.waitForTimeout(4000);
    const cfg = db.settings.alfredCustomerAgent || {};
    r.settingsSaved = cfg.enabled === false && cfg.scope === "picked" && cfg.newCustomersOn === true && cfg.perms?.reschedule === "auto" && cfg.perms?.pricing === true && db.settings.alfredAutoApproveReschedules === true;
    if (!r.settingsSaved) r.savedCfg = JSON.stringify({ cfg, autoRes: db.settings.alfredAutoApproveReschedules });
    r.noSideways = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    await page.screenshot({ path: path.join(OUT, `alfred-customers-${label}.png`), fullPage: false });
    all[label] = r;
    await ctx.close();
  }
  console.log(JSON.stringify({ all, errs }, null, 1));
  const ok = Object.values(all).every(r => Object.entries(r).every(([k, v]) => k === "savedCfg" || v === true)) && !errs.length;
  console.log(ok ? "PASS" : "FAIL");
  await browser.close(); process.exit(ok ? 0 : 1);
})();
