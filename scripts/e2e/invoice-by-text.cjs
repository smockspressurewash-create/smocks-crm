// Sending an invoice from the Dashboard job screen and the Invoices page, desktop + phone:
//   a customer with only a phone number gets it by text (and it's saved to the Inbox),
//   a customer with an email still goes by email, never by text.
// Supabase, /api and Google are mocked — nothing touches production data.
//   node scripts/e2e/invoice-by-text.cjs http://127.0.0.1:5193
const OUT = require("path").join(require("os").tmpdir(), "crewboss-e2e"); require("fs").mkdirSync(OUT, { recursive: true });
const { chromium } = require("playwright-core");
const BASE = process.argv[2] || "http://127.0.0.1:5193";
const REF = "boaqaihymgmrhnjtiqrs", KEY = `sb-${REF}-auth-token`;
const b64u = o => Buffer.from(JSON.stringify(o)).toString("base64url");
const UID = "11111111-2222-4333-8444-555555555555", now = Math.floor(Date.now() / 1000), EMAIL = "owner@example.com";
const jwt = b64u({ alg: "HS256", typ: "JWT" }) + "." + b64u({ sub: UID, email: EMAIL, role: "authenticated", aud: "authenticated", exp: now + 3600, iat: now }) + ".sig";
const user = { id: UID, aud: "authenticated", role: "authenticated", email: EMAIL, app_metadata: { provider: "email" }, user_metadata: {} };
const session = { access_token: jwt, token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token: "r", user };
const d = new Date(), TODAY = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const OWNER = { id: "owner_" + EMAIL, role: "owner", owner_id: UID, user_id: UID, status: "active", email: EMAIL, firstName: "Will", lastName: "Smock", permissions: {}, dayClockInAt: null };
const SETTINGS = { companyName: "Crew Boss", twilioSid: "ACtest", twilioToken: "test", twilioFrom: "+17175550001" };

async function run(browser, screen, label, viewport, mobile, hasEmail) {
  const name = `${screen}-${label}-${hasEmail ? "email" : "phone-only"}`;
  const cust = { id: "c0000000-0000-4000-8000-000000000002", owner_id: UID, firstName: "Bob", lastName: "Smith", phone: "(717) 555-0199", email: hasEmail ? "bob@example.com" : "", address: "9 Main St, Hanover, PA", tags: [], totalSpent: 0, createdAt: "2026-02-02" };
  const job = { id: "a0000000-0000-4000-8000-000000000002", owner_id: UID, customerId: cust.id, address: cust.address, status: "completed", completedAt: new Date().toISOString(), scheduledDate: TODAY, amount: 180, crew: [OWNER.id], checklist: [], paymentStatus: "Pending" };
  const ests = [], texts = [], writes = [], errs = [], r = { name };
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile });
  try {
    await ctx.route(new RegExp(REF + "\\.supabase\\.co"), async route => {
      const req = route.request(), p = new URL(req.url()).pathname, one = (req.headers()["accept"] || "").includes("pgrst.object");
      const j = (b, s = 200) => route.fulfill({ status: s, contentType: "application/json", body: JSON.stringify(b) });
      if (p.startsWith("/auth/v1/token")) return j(session);
      if (p.startsWith("/auth/v1/user")) return j(user);
      if (p.startsWith("/realtime")) return route.abort();
      if (req.method() !== "GET") {
        const body = req.postData() || ""; writes.push({ m: req.method(), p, body });
        if (p.endsWith("/estimates") && req.method() === "POST") ests.push(JSON.parse(body));
        if (p.endsWith("/jobs") && req.method() === "PATCH") Object.assign(job, JSON.parse(body));
        return j([{ id: "x" }], 201);
      }
      if (p.endsWith("/employees")) return j(one ? OWNER : [OWNER]);
      if (p.endsWith("/app_settings")) return j(one ? { data: SETTINGS } : [{ data: SETTINGS }]);
      if (p.endsWith("/customers")) return j([cust]);
      if (p.endsWith("/jobs")) return j([job]);
      if (p.endsWith("/estimates")) return j(ests);
      return one ? j({ code: "PGRST116" }, 406) : j([]);
    });
    await ctx.route("**/api/**", route => {
      if (route.request().url().includes("/api/twilio-send")) { texts.push(JSON.parse(route.request().postData())); return route.fulfill({ status: 200, contentType: "application/json", body: '{"sid":"SMtest","status":"queued"}' }); }
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });
    await ctx.route(/googleapis\.com|resend\.com|api\.twilio\.com/, route => route.abort());
    await ctx.addInitScript(([k, v]) => { try { localStorage.setItem(k, v); localStorage.setItem("smocks.lastOwnerSession", "1"); } catch {} }, [KEY, JSON.stringify(session)]);
    const page = await ctx.newPage(); page.setDefaultTimeout(8000); page.on("pageerror", e => errs.push(e.message.slice(0, 160))); page.on("dialog", x => x.accept());
    await page.goto(BASE + "/#/" + screen); await page.waitForTimeout(7000);
    for (const t of ["Not now", "Skip", "Maybe later", "Skip setup", "Got it", "Dismiss", "Later"]) { const b = page.locator(`.fixed.inset-0 button:has-text("${t}")`).first(); if (await b.isVisible().catch(() => false)) { await b.click().catch(() => {}); await page.waitForTimeout(300); } }
    if (screen === "dashboard") {
      await page.locator('button:has-text("Bob Smith"):has-text("checklist")').first().click();
      await page.locator("[data-send-invoice]").first().click();
    } else await page.locator('button:has-text("Send Invoice")').first().click();
    await page.getByText("Preview Invoice").first().waitFor();
    r.note = (await page.locator("[data-invoice-by-text]").count()) === (hasEmail ? 0 : 1);
    await page.waitForTimeout(500); await page.screenshot({ path: `${OUT}/invoice-${name}.png` });
    await page.getByRole("button", { name: "Send", exact: true }).last().click();
    await page.waitForTimeout(3500); await page.screenshot({ path: `${OUT}/invoice-${name}-sent.png` });
    r.oneInvoice = ests.length === 1 && ests[0].jobId === job.id;
    if (hasEmail) r.noText = texts.length === 0;
    else {
      r.texted = texts.length === 1 && texts[0].to === "+17175550199" && texts[0].body.includes("#/estimate/" + ests[0]?.id);
      r.markedSent = !!job.invoiceSentAt;
      r.inInbox = writes.some(w => /inbox/.test(w.p) && w.body.includes("#/estimate/"));
    }
    r.noCrash = errs.length === 0;
  } catch (e) { r.error = false; errs.push(e.message.slice(0, 300)); }
  if (errs.length) r.errs = errs;
  await ctx.close(); return r;
}
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const jobs = [];
  for (const s of ["dashboard", "invoices"]) for (const [l, v, m] of [["desktop", { width: 1440, height: 900 }, false], ["phone", { width: 390, height: 844 }, true]]) jobs.push([s, l, v, m, false]);
  for (const s of ["dashboard", "invoices"]) jobs.push([s, "phone", { width: 390, height: 844 }, true, true]);
  const res = [];
  for (let i = 0; i < jobs.length; i += 3) res.push(...await Promise.all(jobs.slice(i, i + 3).map(a => run(browser, ...a))));
  await browser.close(); res.forEach(r => console.log(JSON.stringify(r)));
  process.exit(res.some(r => Object.values(r).includes(false)) ? 1 : 0);
})();
