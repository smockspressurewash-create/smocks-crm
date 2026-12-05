// Will's trash route day on a phone (390px), two devices on one fake
// database (lib/fake-supabase.cjs). Made-up customers and addresses only;
// Supabase, /api and every outside site are answered locally, so nothing
// touches production and no text is sent.
//
//  1. Optimize a 9-stop day on the Trash Cans page (one stop has no time and
//     no map location yet). The order is saved on the server by the Optimize
//     tap itself.
//  2. Reload; the home page (My Work) and a second device show that order.
//  3. Finish stops out of order on two devices with a slow network and
//     background refreshes: start stop 2, start and finish stop 4, finish
//     stop 2, second device finishes stop 3, first device (old screen) taps
//     Start on stop 3. Every finished stop stays finished on the server and
//     on both screens, "4/9 done" right after a reload, next visits booked
//     once each, background saves never write old values back.
//  3c. A stop finished with no signal (weak signal on the route) stays
//     finished on the screen and reaches the server once the signal is back;
//     the server never ends up with a finish time on an "in progress" stop
//     (the Dec 5 pattern).
//  4. A stop added to today (signup, no time, no map location) goes where it
//     adds the least driving, not at the bottom, gets a time between its
//     neighbours, and nothing else moves.
//  5. Every stop on My Work, the current stop and the trash stop screen has a
//     tap-to-call link, including customers whose number is only in another
//     phone field and customers this phone hasn't loaded yet. Nothing is wider
//     than the screen and no button label on the current stop is cut off.
//  6. Bad rows from earlier days fix themselves: finished-but-"in progress"
//     stops are marked done (next visit booked once); started-never-finished
//     stops show one prompt (Mark done / Move to next route day).
//
//   node scripts/e2e/route-day.cjs http://127.0.0.1:5181
const OUT = require("path").join(require("os").tmpdir(), "crewboss-e2e"); require("fs").mkdirSync(OUT, { recursive: true });
const { chromium } = require("playwright-core");
const { createFakeDb, attach } = require("./lib/fake-supabase.cjs");
const BASE = process.argv[2] || "http://127.0.0.1:5181";
const UID = "11111111-2222-4333-8444-555555555555";
const EMAIL = "will@example.com";

const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const TODAY = ymd(new Date());
const YESTERDAY = ymd(new Date(Date.now() - 86400000));
const iso = () => new Date().toISOString();

// A straight road east of the depot: the shortest route is stop 1, 2, ... 9.
const DEPOT = { lat: 40.2, lng: -76.9 };
const NAMES = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India", "Kilo"];
const addr = i => `${10 + i} Example Ln, Sampletown, PA 17000`;
const spot = i => ({ lat: DEPOT.lat + (i % 2 ? 0.0004 : -0.0004), lng: DEPOT.lng + 0.01 * i });
const GEO = { "100 Depot Rd, Sampletown, PA 17000": DEPOT };
for (let i = 1; i <= 9; i++) GEO[addr(i)] = spot(i);
GEO[addr(10)] = { lat: DEPOT.lat + 0.0006, lng: DEPOT.lng + 0.065 }; // between Foxtrot (6) and Golf (7)
GEO["7 Old Mill Rd, Sampletown, PA 17000"] = { lat: DEPOT.lat + 0.02, lng: DEPOT.lng + 0.03 };

const customer = (i, extra = {}) => ({ id: `cust-${i}`, owner_id: UID, firstName: NAMES[i - 1], lastName: "Test", phone: `(555) 010-01${String(i).padStart(2, "0")}`, email: "", address: addr(i), tags: [], totalSpent: 0, createdAt: "2026-11-01", notes: "", ...extra });
const trashJob = (i, extra = {}) => ({
  id: `job-${i}`, owner_id: UID, customerId: `cust-${i}`, title: "Trash can cleaning", serviceCategory: "trash_can", cansCount: 2, amount: 30,
  address: addr(i), status: "scheduled", scheduledDate: TODAY, scheduledTime: "", crew: [], isRecurring: true, recurringFreq: "weekly",
  checklist: [], preChecklist: [], duringChecklist: [], postChecklist: [], photos: [], videos: [], commLog: [], tags: [],
  loggedHours: 0, createdAt: "2026-11-01", completedAt: null, arrivedAt: null, clockInAt: null, priority: "normal", ...extra,
});

function seed() {
  const customers = [];
  for (let i = 1; i <= 9; i++) customers.push(customer(i));
  // Imported customers whose number is in another phone field.
  customers[1] = { ...customers[1], phone: "", mobile: "(555) 010-0102" };
  customers[6] = { ...customers[6], phone: "", phone2: "(555) 010-0107" };
  customers.push(customer(11, { firstName: "Lima", address: "7 Old Mill Rd, Sampletown, PA 17000" }));
  customers.push(customer(12, { firstName: "Mike", address: "7 Old Mill Rd, Sampletown, PA 17000" }));
  customers.push(customer(13, { firstName: "November", address: "7 Old Mill Rd, Sampletown, PA 17000" }));
  // Today's stops, saved in a scrambled order (times from an old plan).
  const times = { 5: "09:00", 2: "09:10", 8: "09:20", 1: "09:30", 7: "09:40", 3: "09:50", 4: "10:10", 6: "10:20" };
  const jobs = [];
  for (let i = 1; i <= 9; i++) {
    const s = spot(i);
    jobs.push(trashJob(i, i === 9 ? { scheduledTime: "" } : { scheduledTime: times[i], lat: s.lat, lng: s.lng }));
  }
  // Earlier days: finished but left "in progress", and started but never finished.
  jobs.push(trashJob(11, { id: "job-y1", customerId: "cust-11", address: customers[9].address, scheduledDate: YESTERDAY, scheduledTime: "09:00", status: "in_progress", arrivedAt: Date.now() - 86400000, clockInAt: Date.now() - 86400000, completedAt: new Date(Date.now() - 86000000).toISOString() }));
  jobs.push(trashJob(12, { id: "job-y2", customerId: "cust-12", address: customers[10].address, scheduledDate: YESTERDAY, scheduledTime: "09:30", status: "in_progress", arrivedAt: Date.now() - 85000000, clockInAt: Date.now() - 85000000 }));
  jobs.push(trashJob(13, { id: "job-y3", customerId: "cust-13", address: customers[11].address, scheduledDate: YESTERDAY, scheduledTime: "10:00", status: "in_progress", arrivedAt: Date.now() - 84000000, clockInAt: Date.now() - 84000000 }));
  return createFakeDb({
    employees: [{ id: "emp-will", owner_id: UID, user_id: UID, role: "owner", status: "active", email: EMAIL, firstName: "Will", lastName: "Demo", permissions: {} }],
    app_settings: [{ owner_id: UID, updated_at: iso(), data: { companyName: "Demo Trash Co", ownerName: "Will Demo", myEmail: EMAIL, routeStartAddress: "100 Depot Rd, Sampletown, PA 17000", trashCanMinutesPerCan: 5, arrivalTextCustomer: false, onboardingComplete: true } }],
    customers, jobs,
  });
}

// Kept outside the run so a crash still prints what was checked so far.
const checks = {}; const errs = []; const notes = [];
(async () => {
  const db = seed();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const ok = (k, v, info) => { checks[k] = !!v; if (!v && info !== undefined) notes.push(`${k}: ${typeof info === "string" ? info : JSON.stringify(info)}`); };
  let slowA = false, staleReadA = 0, noSignalA = false;
  const apiCalls = [];
  const api = (route, req, u) => {
    apiCalls.push(u.pathname);
    if (u.pathname === "/api/geocode") {
      let body = {}; try { body = JSON.parse(req.postData() || "{}"); } catch {}
      const found = {}; for (const a of body.addresses || []) if (GEO[a]) found[a] = GEO[a];
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ found, missed: [] }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  };
  const device = async (label) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, geolocation: { latitude: DEPOT.lat, longitude: DEPOT.lng }, permissions: ["geolocation"] });
    await attach(ctx, db, { label, ownerUid: UID, email: EMAIL, api, fail: () => label === "A" && noSignalA, delay: ({ method, table, sp }) => {
      if (label !== "A" || table !== "jobs") return 0;
      if (method === "GET" && staleReadA && sp.get("select") === "*") { const d = staleReadA; staleReadA = 0; return d; }
      return slowA ? (method === "GET" ? 2500 : 900) : 0;
    } });
    // Page-side record of every job write with the code that made it.
    await ctx.addInitScript(() => {
      const orig = window.fetch; window.__jobWrites = [];
      window.fetch = function (input, init) {
        try {
          const url = String(input && input.url || input); const method = (init && init.method) || (input && input.method) || "GET";
          if (/\/rest\/v1\/jobs/.test(url) && method !== "GET" && method !== "HEAD") window.__jobWrites.push({ t: Date.now(), method, url, body: init && init.body, stack: String(new Error().stack).split("\n").slice(2, 9).join(" | ") });
        } catch {}
        return orig.apply(this, arguments);
      };
    });
    const pg = await ctx.newPage();
    pg.on("pageerror", e => errs.push(label + ": " + e.message.slice(0, 200)));
    pg.on("dialog", d => d.accept());
    await pg.clock.install();
    return { ctx, pg, label };
  };
  const dismiss = async pg => { for (const t of ["Not now", "Skip", "Maybe later", "Skip setup", "Got it", "Dismiss", "Later", "Close"]) { const b = pg.locator(`.fixed.inset-0 button:has-text("${t}")`).first(); if (await b.isVisible().catch(() => false)) await b.click().catch(() => {}); } };
  const refresh = async pg => { // what a realtime change or returning to the app does
    await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); document.dispatchEvent(new Event("visibilitychange")); });
  };
  const myWork = pg => pg.evaluate(() => {
    const label = [...document.querySelectorAll("span")].find(s => s.textContent.trim() === "Today's stops");
    const box = label && label.parentElement && label.parentElement.parentElement;
    const doneTxt = (document.body.innerText.match(/(\d+)\/(\d+) done/) || [])[0] || null;
    if (!box) return { names: [], done: doneTxt };
    const rows = [...box.querySelectorAll("button")].filter(b => /🗑/.test(b.textContent || ""));
    return { done: doneTxt, names: rows.map(b => ((b.textContent || "").match(/🗑\s*([A-Za-z]+) Test/) || [])[1] || "?") };
  });
  const serverOrder = () => db.rows("jobs").filter(j => j.scheduledDate === TODAY && j.status !== "cancelled").map(j => ({ n: NAMES[Number(j.id.split("-")[1]) - 1], t: j.scheduledTime || "", min: (/^(\d{1,2}):(\d{2})/.exec(j.scheduledTime || "") || []).slice(1).reduce((a, x, i) => a + (i ? +x : +x * 60), 0) }))
    .sort((a, b) => (a.t ? a.min : 9999) - (b.t ? b.min : 9999)).map(x => x.n);
  const status = id => db.get("jobs", id)?.status;
  const nextVisits = id => { const j = db.get("jobs", id); return db.rows("jobs").filter(x => x.id !== id && x.customerId === j.customerId && x.scheduledDate > TODAY && x.status !== "cancelled").length; };

  const A = await device("A");
  const B = await device("B");
  const optimized = NAMES.slice(0, 9);

  // ── 1. Optimize the day on the Trash Cans page ────────────────────────────
  await A.pg.goto(BASE + "/#/trashcans"); await A.pg.waitForTimeout(9000); await dismiss(A.pg);
  await A.pg.locator("[data-route-optimize]").first().click().catch(e => errs.push("optimize click: " + e.message.slice(0, 100)));
  await A.pg.waitForTimeout(4000);
  ok("optimize_savedOnServerWithoutExtraTap", JSON.stringify(serverOrder()) === JSON.stringify(optimized), serverOrder());
  const saveBtn = A.pg.locator("button", { hasText: "Save this order" }).first();
  if (await saveBtn.isVisible().catch(() => false)) { await saveBtn.click(); await A.pg.waitForTimeout(3000); }
  ok("optimize_serverOrder", JSON.stringify(serverOrder()) === JSON.stringify(optimized), serverOrder());
  await A.pg.screenshot({ path: `${OUT}/route-day-1-optimized.png` });

  // ── 2. Reload: My Work and the second device show the optimized order ─────
  await A.pg.goto(BASE + "/#/dashboard"); await A.pg.reload(); await A.pg.waitForTimeout(9000); await dismiss(A.pg);
  await B.pg.goto(BASE + "/#/dashboard"); await B.pg.waitForTimeout(9000); await dismiss(B.pg);
  let a = await myWork(A.pg), b = await myWork(B.pg);
  ok("reload_orderA", JSON.stringify(a.names) === JSON.stringify(optimized), a.names);
  ok("reload_orderB", JSON.stringify(b.names) === JSON.stringify(optimized), b.names);
  await A.pg.screenshot({ path: `${OUT}/route-day-2-mywork.png`, fullPage: true });

  // ── 5. Phones (checked before anything is finished) ───────────────────────
  const telInfo = await A.pg.evaluate(() => {
    const label = [...document.querySelectorAll("span")].find(s => s.textContent.trim() === "Today's stops");
    const box = label && label.parentElement && label.parentElement.parentElement;
    const tels = box ? [...box.querySelectorAll('a[href^="tel:"]')].map(x => x.getAttribute("href")) : [];
    const all = [...document.querySelectorAll('a[href^="tel:"]')].map(x => x.getAttribute("href"));
    return { tels, all };
  });
  ok("phones_everyStopRow", telInfo.tels.length >= 9, telInfo.tels);
  ok("phones_altFieldShown", telInfo.all.some(h => h.replace(/\D/g, "").endsWith("5550100102")) && telInfo.all.some(h => h.replace(/\D/g, "").endsWith("5550100107")), telInfo.all);
  ok("phones_activeCardCall", await A.pg.locator('a[href^="tel:"]', { hasText: "Call" }).first().isVisible().catch(() => false));
  ok("layout_noOverflow390", !(await A.pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)));
  // The current stop's buttons (Text, Call, Report, Cans not out, Skip): no
  // label cut off at 390px.
  const actionFit = await A.pg.evaluate(() => [...(document.querySelector("[data-text-customer]")?.parentElement?.children || [])].map(el => ({ t: (el.textContent || "").trim().slice(0, 18), fits: el.scrollWidth <= el.clientWidth + 1, w: el.clientWidth })));
  ok("layout_stopActionsFit390", actionFit.length >= 4 && actionFit.every(x => x.fits), actionFit);

  // ── 3. Finish out of order, two devices, slow network ─────────────────────
  slowA = true;
  const clickStart = async pg => { await pg.locator("[data-start-job]").first().click(); await pg.waitForTimeout(1500); };
  const clickFinish = async pg => { await pg.locator("[data-finish-job]").first().click(); await pg.waitForTimeout(3500); };
  const openStop = async (pg, name) => { await pg.locator(`button:has-text("🗑 ${name} Test")`).first().click(); await pg.waitForTimeout(1200); };
  await clickStart(A.pg); await clickFinish(A.pg);                       // stop 1 done in order
  await clickStart(A.pg);                                                // stop 2 started (left open)
  await openStop(A.pg, "Delta");                                         // jump ahead to stop 4
  await A.pg.locator("[data-trash-start]").first().click().catch(e => errs.push("A start Delta: " + e.message.slice(0, 80))); await A.pg.waitForTimeout(1500);
  await refresh(A.pg); await A.pg.waitForTimeout(800);                  // a refresh lands while stop 4 is open
  await A.pg.locator("[data-trash-finish]").first().click().catch(e => errs.push("A finish Delta: " + e.message.slice(0, 80))); await A.pg.waitForTimeout(4000);
  if (await A.pg.locator("[data-trash-compact]").first().isVisible().catch(() => false)) await A.pg.keyboard.press("Escape").catch(() => {});
  await refresh(A.pg); await A.pg.waitForTimeout(1500);
  await clickFinish(A.pg);                                               // back to stop 2, finish it
  await refresh(B.pg); await B.pg.waitForTimeout(2500);
  await openStop(B.pg, "Charlie");                                       // second device does stop 3
  await B.pg.locator("[data-trash-start]").first().click().catch(e => errs.push("B start Charlie: " + e.message.slice(0, 80))); await B.pg.waitForTimeout(1200);
  await B.pg.locator("[data-trash-finish]").first().click().catch(e => errs.push("B finish Charlie: " + e.message.slice(0, 80))); await B.pg.waitForTimeout(3000);
  // First device still shows stop 3 as next (old screen) and taps Start on it.
  const aActive = await A.pg.evaluate(() => document.body.innerText.includes("Charlie Test"));
  if (aActive && await A.pg.locator("[data-start-job]").first().isVisible().catch(() => false)) await clickStart(A.pg);
  // Background refreshes, polls and autosaves on both devices.
  for (let k = 0; k < 2; k++) {
    await refresh(A.pg); await refresh(B.pg);
    await A.pg.clock.fastForward("02:10"); await B.pg.clock.fastForward("02:10");
    await A.pg.waitForTimeout(4500); await B.pg.waitForTimeout(1000);
  }
  slowA = false;
  await A.pg.waitForTimeout(3000);
  const done4 = ["job-1", "job-2", "job-3", "job-4"];
  ok("server_finishedStayFinished", done4.every(id => status(id) === "completed" && !!db.get("jobs", id).completedAt), done4.map(id => [id, status(id), db.get("jobs", id).completedAt]));
  ok("server_othersOpen", ["job-5", "job-6", "job-7", "job-8", "job-9"].every(id => status(id) !== "completed"), ["job-5", "job-6", "job-7", "job-8", "job-9"].map(status));
  ok("server_staleStartKeptFinish", status("job-3") === "completed");
  ok("server_nextVisitsOnce", done4.every(id => nextVisits(id) === 1), done4.map(nextVisits));
  ok("server_orderKept", JSON.stringify(serverOrder()) === JSON.stringify(optimized), serverOrder());
  a = await myWork(A.pg); b = await myWork(B.pg);
  if (process.env.DEBUG) console.log("DEBUG B", JSON.stringify({ reads: (db.reads || []).filter(r => r.device === "B" && r.table === "jobs").map(r => new Date(r.t).toISOString().slice(11, 19) + " " + r.query.slice(0, 60)), local: await B.pg.evaluate(() => JSON.parse(localStorage.getItem("smocks.jobs") || "[]").filter(j => /^job-/.test(j.id)).map(j => j.id + ":" + j.status)) }));
  ok("screen_A_4of9", a.done === "4/9 done", a.done);
  ok("screen_B_4of9", b.done === "4/9 done", b.done);
  ok("screen_A_orderKept", JSON.stringify(a.names) === JSON.stringify(optimized), a.names);
  // 3b. A background refresh that left before a finish (weak signal, big
  // download) lands after it, once a quicker refresh has already come back.
  staleReadA = 25000;
  await refresh(A.pg); await A.pg.waitForTimeout(700);                    // slow refresh leaves now
  await clickStart(A.pg); await clickFinish(A.pg);                         // stop 5 finished
  await refresh(A.pg); await A.pg.waitForTimeout(2500);                    // quick refresh (the finish's own change event)
  await A.pg.clock.fastForward("00:20");                                   // time passes on the phone
  await A.pg.waitForTimeout(22000);                                        // the old refresh lands
  const afterStale = await myWork(A.pg);
  await A.pg.clock.fastForward("00:31"); await A.pg.waitForTimeout(4000);  // a background save pass
  ok("staleRead_screenKeepsFinish", afterStale.done === "5/9 done", afterStale.done);
  ok("staleRead_serverKeepsFinish", status("job-5") === "completed" && !!db.get("jobs", "job-5").completedAt, [status("job-5"), db.get("jobs", "job-5").completedAt]);
  // Right after a reload (before the background fetch finishes).
  slowA = true;
  await A.pg.reload(); await A.pg.waitForTimeout(2500);
  const early = await myWork(A.pg);
  await A.pg.waitForTimeout(7000); slowA = false; await A.pg.waitForTimeout(3000);
  const late = await myWork(A.pg);
  ok("reload_5of9_immediately", early.done === "5/9 done", early.done);
  ok("reload_5of9_after_fetch", late.done === "5/9 done", late.done);

  // 3c. Stop 6 finished with no signal, signal back a bit later.
  await dismiss(A.pg);
  await clickStart(A.pg);                                                   // stop 6 started (signal fine)
  const started6 = status("job-6");
  noSignalA = true;
  await clickFinish(A.pg); await A.pg.waitForTimeout(1500);                 // Finish with no signal
  const offlineView = await myWork(A.pg);
  await A.pg.clock.fastForward("00:20"); await A.pg.waitForTimeout(2000);   // still no signal
  noSignalA = false;                                                        // signal back
  await A.pg.clock.fastForward("00:31"); await A.pg.waitForTimeout(5000);   // retries / background save pass
  await refresh(A.pg); await A.pg.waitForTimeout(4000);                     // a refresh after
  await A.pg.clock.fastForward("00:20"); await A.pg.waitForTimeout(4000);
  const backView = await myWork(A.pg);
  ok("noSignal_screenKeepsFinish", offlineView.done === "6/9 done" && backView.done === "6/9 done", [started6, offlineView.done, backView.done]);
  ok("noSignal_serverFinished", status("job-6") === "completed" && !!db.get("jobs", "job-6").completedAt, [status("job-6"), db.get("jobs", "job-6").completedAt]);
  const halfDone = db.rows("jobs").filter(j => j.completedAt && (j.status === "in_progress" || j.status === "scheduled") && j.scheduledDate === TODAY).map(j => [j.id, j.status, j.completedAt, j.clockInAt]);
  ok("noSignal_neverHalfFinished", halfDone.length === 0, halfDone);

  // ── 4. A stop added to today mid-day ──────────────────────────────────────
  db.rows("customers").push(customer(10));
  db.rows("jobs").push(trashJob(10, { createdAt: TODAY, scheduledTime: "" }));
  await refresh(A.pg); await A.pg.waitForTimeout(6000);
  await A.pg.clock.fastForward("02:10"); await A.pg.waitForTimeout(5000);
  a = await myWork(A.pg);
  const withNew = [...optimized.slice(0, 6), "Kilo", ...optimized.slice(6)];
  ok("added_placedByMap_screen", JSON.stringify(a.names) === JSON.stringify(withNew), a.names);
  ok("added_timeBetweenNeighbours_server", JSON.stringify(serverOrder()) === JSON.stringify(withNew), serverOrder());
  ok("added_othersNotMoved", ["job-1", "job-2", "job-3", "job-4", "job-5", "job-6", "job-7", "job-8", "job-9"].every(id => !!db.get("jobs", id).scheduledTime));
  await A.pg.screenshot({ path: `${OUT}/route-day-4-added.png`, fullPage: true });

  // Phone on the trash stop screen for a customer this phone never loaded.
  db.rows("customers").push(customer(14, { firstName: "Oscar", phone: "", mobile: "(555) 010-0114" }));
  db.rows("jobs").push(trashJob(14, { customerId: "cust-14", address: addr(10), scheduledTime: "16:00", lat: GEO[addr(10)].lat, lng: GEO[addr(10)].lng }));
  const custGetsBefore = db.log.length;
  await refresh(A.pg); await A.pg.waitForTimeout(5000);
  await openStop(A.pg, "Oscar");
  ok("phones_trashStopScreen", await A.pg.locator('[data-trash-compact] a[href^="tel:"]').first().isVisible().catch(() => false));
  await A.pg.screenshot({ path: `${OUT}/route-day-5-stop.png` });
  void custGetsBefore;

  // ── 6. Earlier days' bad rows ─────────────────────────────────────────────
  const apiBeforeHeal = apiCalls.length;
  ok("heal_finishedMarkedDone", status("job-y1") === "completed", status("job-y1"));
  ok("heal_nextVisitOnce", db.rows("jobs").filter(x => x.customerId === "cust-11" && x.scheduledDate > YESTERDAY && x.status !== "cancelled").length === 1);
  // Back on the home page after a reload (this also closes the stop screen
  // opened above, which covers the whole page).
  await A.pg.goto(BASE + "/#/dashboard"); await A.pg.reload(); await A.pg.waitForTimeout(8000); await dismiss(A.pg);
  const prompt = A.pg.locator("[data-stuck-stops]").first();
  ok("heal_promptShown", await prompt.isVisible().catch(() => false) && /2 stops? .*started but never marked done/i.test(await prompt.innerText().catch(() => "")), await prompt.innerText().catch(() => "(no prompt)"));
  const markDone = A.pg.locator("[data-stuck-stops] button", { hasText: "Mark done" }).first();
  if (await markDone.isVisible().catch(() => false)) { await markDone.click({ timeout: 10000 }).catch(e => errs.push("mark done click: " + e.message.slice(0, 120))); await A.pg.waitForTimeout(3000); }
  ok("heal_promptGone", !(await prompt.isVisible().catch(() => false)));
  ok("heal_markDone", status("job-y2") === "completed" && status("job-y3") === "completed", [status("job-y2"), status("job-y3")]);
  ok("heal_noTextsOrCharges", !apiCalls.slice(apiBeforeHeal).some(p => /twilio|sms|stripe|charge/i.test(p)), apiCalls.slice(apiBeforeHeal));
  await A.pg.screenshot({ path: `${OUT}/route-day-6-home.png`, fullPage: true });

  // Which code wrote job statuses, for the record.
  const writesA = await A.pg.evaluate(() => window.__jobWrites || []).catch(() => []);
  const statusWrites = db.log.filter(e => e.table === "jobs" && e.body && !Array.isArray(e.body) && "status" in e.body).map(e => `${e.device} ${e.method} ${decodeURIComponent(e.query)} ${JSON.stringify(e.body).slice(0, 120)}`);
  const staleWrites = db.log.filter(e => e.table === "jobs" && e.method === "PATCH" && e.body && ("completedAt" in e.body || "scheduledDate" in e.body) && !("status" in e.body)).map(e => `${e.device} ${decodeURIComponent(e.query)} ${JSON.stringify(e.body).slice(0, 160)}`);
  console.log(JSON.stringify({ checks, notes, errs: errs.slice(0, 12), statusWrites: statusWrites.slice(0, 40), otherCompletedAtOrDateWrites: staleWrites.slice(0, 20), pageWritesA: writesA.length }, null, 1));
  const pass = Object.values(checks).every(Boolean) && !errs.length;
  console.log(pass ? "PASS" : `FAIL (${Object.entries(checks).filter(([, v]) => !v).map(([k]) => k).join(", ")})`);
  await browser.close();
  process.exit(pass ? 0 : 1);
})().catch(e => { console.error(e); console.log(JSON.stringify({ checksSoFar: checks, notes, errs: errs.slice(0, 12) }, null, 1)); console.log("FAIL (crashed)"); process.exit(1); });
