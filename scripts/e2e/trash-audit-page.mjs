// node scripts/e2e/trash-audit-page.mjs [--old]
// Trash can audit: the owner's Trash Cans page (src/components/pages/
// TrashCanPage.tsx) with live-like synthetic data, on a fixed clock (Saturday
// 2026-12-05, America/New_York). No browser: the page function is called
// with a tiny stand-in for React's state (useState values kept between
// "renders"), its buttons are pressed by calling their onClick, and every
// save goes to an in-memory Supabase. Synthetic data only.
//   - the Upcoming Visits count and the Route days counts
//   - a customer card manages the customer's real next visit, so picking a
//     trash day never moves a visit the crew already started (the Dec 11 pile-up)
//   - Move day (one time), Take Off Schedule and Put Back on Schedule leave
//     visits that happened alone
//   - editing a 13-week customer keeps the 13-week repeat
//   - the "fees needing collection" box: amount shown, no second charge, a
//     sent invoice is never changed
import { load, check, done, OLD, setClock, fakeTables } from "./trash-audit-lib.mjs";

process.env.TZ = "America/New_York";
setClock("2026-12-05T15:00:00Z");

const { React, TrashCanPage } = await load(`import React from "react"; export { React }; export { TrashCanPage } from "./src/components/pages/TrashCanPage.tsx";`, "node");

// ── A stand-in for React's hooks: state kept by call order between renders ──
let store = new Map(), idx = 0;
const slot = init => { const i = idx++; if (!store.has(i)) store.set(i, init()); return i; };
React.useState = init => { const i = slot(() => (typeof init === "function" ? init() : init)); return [store.get(i), v => store.set(i, typeof v === "function" ? v(store.get(i)) : v)]; };
React.useRef = init => store.get(slot(() => ({ current: init })));
React.useEffect = React.useLayoutEffect = () => {};
React.useMemo = fn => fn();
React.useCallback = fn => fn;

// ── Element tree helpers ──────────────────────────────────────────────────
const isEl = n => n && typeof n === "object" && !Array.isArray(n) && "props" in n && "type" in n;
const walk = (n, f) => { if (Array.isArray(n)) return n.forEach(x => walk(x, f)); if (!isEl(n)) return; f(n); walk(n.props?.children, f); };
const textOf = n => Array.isArray(n) ? n.map(textOf).join("") : isEl(n) ? textOf(n.props?.children) : (typeof n === "string" || typeof n === "number") ? String(n) : "";
const within = (root, pred) => { const out = []; walk(root, el => { if (pred(el)) out.push(el); }); return out; };

// ── Fakes ─────────────────────────────────────────────────────────────────
let charges = [], texts = [];
globalThis.__fakes.stripe = {
  chargeSavedPaymentMethod: async (cus, pm, cents, cur, desc) => { charges.push({ cus, pm, cents, desc }); return { status: "succeeded", id: "pi_demo_" + charges.length }; },
  sendPaymentReceipt: async () => ({}), matchStripeCards: async () => ({}),
};
globalThis.__fakes.messaging = { twilioSend: async (_s, to, body) => { texts.push({ to, body }); return { sid: "SMdemo" }; }, logOutboundSmsToInbox: async () => ({}), sendEmail: async () => ({}), getFreshOwnerGoogleToken: async () => null };
globalThis.window.confirm = () => true;
globalThis.window.setTimeout = setTimeout;
let promptAnswer = null;
globalThis.window.prompt = () => promptAnswer;

// ── Synthetic business ────────────────────────────────────────────────────
const OWNER = "owner-demo";
const SETTINGS = { trashCanCostPerCan: 15, taxRate: 6, trashCanInconvenienceFeeAmount: 15 };
const Q = { serviceCategory: "trash_can", isRecurring: true, recurringMode: "weeks", recurringInterval: 13, recurringFreq: "quarterly", dayAssignmentConfirmed: true, owner_id: OWNER, cansCount: 1, amount: 15, scheduledTime: "09:00" };
const cust = (id, last, extra = {}) => ({ id, owner_id: OWNER, firstName: last, lastName: "Demo", address: `${last.length + 10} Sample Ln, York, PA 17402`, phone: "", ...extra });
const visit = (id, customerId, scheduledDate, extra = {}) => ({ id, customerId, scheduledDate, status: "scheduled", address: "1 Sample Ln, York, PA 17402", ...Q, ...extra });
const STARTED = { status: "in_progress", arrivedAt: "2026-12-03T14:10:00Z" };            // crew got there, never closed
const FINISHED_FLIPPED = { status: "in_progress", completedAt: "2026-12-03T14:40:00Z" };  // finished, status flipped back

// One page on screen: its props, its saved rows (the fake Supabase) and helpers.
function openPage({ jobs, customers, estimates = [] }) {
  store = new Map();
  const db = fakeTables({ jobs, customers, estimates });
  globalThis.__fakes.supabase = db.client;
  const st = { jobs: jobs.map(j => ({ ...j })), customers: customers.map(c => ({ ...c })), toasts: [], db };
  const props = () => ({
    jobs: st.jobs, customers: st.customers, settings: SETTINGS, ownerId: OWNER, employees: [],
    setJobs: f => { st.jobs = typeof f === "function" ? f(st.jobs) : f; },
    setCustomers: f => { st.customers = typeof f === "function" ? f(st.customers) : f; },
    setSettings: () => {}, toast: m => st.toasts.push(String(m)), markRecentlyDeleted: () => {},
  });
  st.render = () => { idx = 0; st.tree = TrashCanPage(props()); return st; };
  st.all = pred => within(st.tree, pred);
  st.one = (pred, what) => { const el = st.all(pred)[0]; if (!el) throw new Error("not on the page: " + what); return el; };
  st.press = async (el, arg) => { await el.props.onClick?.(arg || { stopPropagation() {}, preventDefault() {} }); st.render(); };
  st.change = async (el, value) => { await el.props.onChange?.({ target: { value } }); st.render(); };
  st.tab = name => st.press(st.one(el => el.type === "button" && el.key === name, "tab " + name));
  // A customer card's Edit (pencil) button, then the edit box.
  st.editCustomer = async id => {
    await st.tab("customers");
    const card = st.one(el => el.key === id && el.type === "div", "card " + id);
    await st.press(within(card, el => el.type === "button" && el.props.title === "Edit")[0]);
  };
  st.modal = () => st.one(el => typeof el.props?.className === "string" && el.props.className.includes("fixed inset-0 z-[999]"), "edit box");
  st.button = (re, root = st.tree) => within(root, el => typeof el.props?.onClick === "function" && re.test(textOf(el.props.children))).pop();
  st.row = id => db.t.jobs.find(j => j.id === id);
  st.inserted = () => db.log.filter(w => w.table === "jobs" && w.op === "insert").flatMap(w => w.rows);
  return st.render();
}

// ── 1. Counts: Upcoming Visits and the Route days ─────────────────────────
{
  const customers = ["A", "B", "C", "D", "F", "G", "H"].map(n => cust("cust-" + n.toLowerCase(), "Cust" + n));
  const jobs = [
    visit("a1", "cust-a", "2026-12-03", STARTED), visit("a2", "cust-a", "2027-03-04"),
    visit("b1", "cust-b", "2026-12-03", FINISHED_FLIPPED), visit("b2", "cust-b", "2027-03-04"),
    visit("c1", "cust-c", "2026-12-05"),
    visit("d1", "cust-d", "2027-03-03"),
    visit("f1", "cust-f", "2026-12-03", { status: "completed", completedAt: "2026-12-03T15:00:00Z" }), visit("f2", "cust-f", "2027-03-04"),
    // G's trash day became Friday after the 12-03 visit (started, never closed).
    visit("g1", "cust-g", "2026-12-03", STARTED), visit("g2", "cust-g", "2027-03-05"),
    // H finished 12-03 (status flipped back) and skipped 03-04: next visit 06-03.
    visit("h1", "cust-h", "2026-12-03", FINISHED_FLIPPED), visit("h2", "cust-h", "2027-06-03"),
  ];
  const p = openPage({ jobs, customers });
  const upcoming = p.one(el => el.props?.label === "Upcoming Visits", "Upcoming Visits").props.value;
  check("U1", "Upcoming Visits shows the 7 visits still to come, not 11 (the four 12-03 visits the crew started or finished, never closed, counted too)", upcoming === "7", { upcoming });
  await p.tab("routes");
  const days = Object.fromEntries(p.all(el => el.props?.["data-route-day"]).map(el => [el.props["data-route-day"], within(el, x => x.props?.["data-route-day-count"] !== undefined).map(x => textOf(x.props.children)).join("") + " / " + textOf(el.props.children)]));
  const count = d => Number((days[d] || "").match(/(\d+) customer/)?.[1] || 0);
  check("U2", "Route day Thu 2027-03-04 has the 3 customers booked that day, not 5 (not the customer whose trash day moved to Friday, nor the one who skipped 03-04)", count("2027-03-04") === 3, days);
  check("U3", "the customer whose trash day moved shows once, on Fri 2027-03-05", count("2027-03-05") === 1 && !/CustG/.test(days["2027-03-04"] || ""), days);
}

// ── 2. Customer card whose only open row is a visit the crew started ──────
{
  const jobs = [
    visit("k0", "cust-k", "2026-09-03", { status: "completed", completedAt: "2026-09-03T15:00:00Z" }),
    visit("k1", "cust-k", "2026-12-03", STARTED),
  ];
  const p = openPage({ jobs, customers: [cust("cust-k", "CustK")] });
  await p.editCustomer("cust-k");
  const fri = p.all(el => el.props?.["data-trash-day-pick"] === 5)[0];
  if (fri) await p.press(fri);
  await p.press(p.button(/Save Changes|Put Back on Schedule/, p.modal()));
  const k1 = p.row("k1"), added = p.inserted();
  check("K1", "saving the card of a customer whose open row is the 12-03 visit the crew started leaves that visit on 12-03 (it happened); it is not moved to Fri 12-11",
    k1.scheduledDate === "2026-12-03" && k1.status === "in_progress", { k1, toasts: p.toasts });
  const nv = added[0];
  check("K2", "the customer gets a new visit on the cycle, Thu 2027-03-04, open and repeating every 13 weeks",
    added.length === 1 && nv.customerId === "cust-k" && nv.scheduledDate === "2027-03-04" && nv.status === "scheduled" && !nv.arrivedAt && !nv.completedAt && nv.recurringMode === "weeks" && Number(nv.recurringInterval) === 13, { added });
}

// ── 3. Customer with a started 12-03 row and a booked 03-04 visit ─────────
{
  const jobs = [visit("l1", "cust-l", "2026-12-03", STARTED), visit("l2", "cust-l", "2027-03-04")];
  const p = openPage({ jobs, customers: [cust("cust-l", "CustL")] });
  await p.editCustomer("cust-l");
  const fri = p.all(el => el.props?.["data-trash-day-pick"] === 5)[0];
  if (fri) await p.press(fri);
  await p.press(p.button(/Save Changes|Put Back on Schedule/, p.modal()));
  check("L1", "picking Friday on the card moves the customer's real next visit: Thu 2027-03-04 -> Fri 2027-03-05", p.row("l2").scheduledDate === "2027-03-05", { l2: p.row("l2") });
  check("L2", "the visit started on 12-03 stays on 12-03: no extra Friday 12-11 visit (the Dec 11 pile-up)", p.row("l1").scheduledDate === "2026-12-03", { l1: p.row("l1") });
}

// ── 4. Move day (one time) on today's route ───────────────────────────────
{
  const jobs = [
    visit("m1", "cust-m1", "2026-12-05"),
    visit("m2", "cust-m2", "2026-12-05", { status: "scheduled", completedAt: "2026-12-05T14:20:00Z" }), // finished, status flipped back
    visit("m3", "cust-m3", "2026-12-05", { status: "scheduled", arrivedAt: "2026-12-05T14:55:00Z" }),   // crew is there now
  ];
  const p = openPage({ jobs, customers: [cust("cust-m1", "CustMa"), cust("cust-m2", "CustMb"), cust("cust-m3", "CustMc")] });
  promptAnswer = "2026-12-12";
  await p.press(p.one(el => el.props?.["data-move-day"] !== undefined && typeof el.props.onClick === "function", "Move day"));
  promptAnswer = null;
  check("M1", "Move day (one time) on today's route moves the stop nobody has been to (12-05 -> 12-12, usual cycle kept)",
    p.row("m1").scheduledDate === "2026-12-12" && (p.row("m1").tags || []).includes("usual-cycle:2026-12-05"), { m1: p.row("m1") });
  check("M2", "the stop already finished (finish time kept, status flipped back) and the stop the crew is at stay on 12-05",
    p.row("m2").scheduledDate === "2026-12-05" && p.row("m3").scheduledDate === "2026-12-05", { m2: p.row("m2"), m3: p.row("m3") });
}

// ── 5. Take Off Schedule ──────────────────────────────────────────────────
{
  const jobs = [visit("n1", "cust-n", "2026-12-03", FINISHED_FLIPPED), visit("n2", "cust-n", "2027-03-04")];
  const p = openPage({ jobs, customers: [cust("cust-n", "CustN")] });
  await p.editCustomer("cust-n");
  await p.press(p.button(/Take Off Schedule/, p.modal()));
  check("T1", "Take Off Schedule cancels the visit still to come (03-04)", p.row("n2").status === "cancelled", { n2: p.row("n2") });
  check("T2", "the visit finished on 12-03 (status left 'in progress') stays in the customer's history, not cancelled; it only stops repeating",
    p.row("n1").status !== "cancelled" && p.row("n1").completedAt && p.row("n1").isRecurring === false, { n1: p.row("n1") });
}

// ── 6. Put Back on Schedule ───────────────────────────────────────────────
{
  // Finished 12-03, then taken off the schedule (stopped repeating).
  const jobs = [visit("p1", "cust-p", "2026-12-03", { status: "completed", completedAt: "2026-12-03T15:00:00Z", isRecurring: false, paymentStatus: "paid" })];
  const p = openPage({ jobs, customers: [cust("cust-p", "CustP")] });
  await p.editCustomer("cust-p");
  const m = p.modal();
  await p.change(within(m, el => typeof el.props?.onChange === "function" && within(el, o => o.type === "option" && o.props.value === "quarterly").length > 0)[0], "quarterly");
  await p.change(within(p.modal(), el => el.props?.type === "date" && typeof el.props.onChange === "function")[0], "2027-03-04");
  await p.press(p.button(/Put Back on Schedule|Save Changes/, p.modal()));
  const p1 = p.row("p1"), added = p.inserted();
  check("B1", "Put Back on Schedule keeps the finished 12-03 visit as it was (completed, finish time and payment kept)",
    p1.status === "completed" && p1.completedAt === "2026-12-03T15:00:00Z" && p1.scheduledDate === "2026-12-03" && p1.paymentStatus === "paid", { p1 });
  check("B2", "and books a new visit on 2027-03-04 repeating every 13 weeks (not paid)",
    added.length === 1 && added[0].scheduledDate === "2027-03-04" && added[0].status === "scheduled" && added[0].recurringMode === "weeks" && Number(added[0].recurringInterval) === 13 && !added[0].paymentStatus, { added });
}

// ── 7. Editing a 13-week customer whose repeat name isn't saved ───────────
{
  const jobs = [visit("q1", "cust-q", "2027-03-03", { recurringFreq: null })];
  const p = openPage({ jobs, customers: [cust("cust-q", "CustQ")] });
  await p.editCustomer("cust-q");
  await p.change(within(p.modal(), el => el.props?.["data-edit-cans"] !== undefined)[0], "2");
  await p.press(p.button(/Save Changes/, p.modal()));
  const q1 = p.row("q1");
  check("Q1", "changing only the cans of a 13-week customer keeps them every 13 weeks (not switched to weekly)",
    q1.recurringMode === "weeks" && Number(q1.recurringInterval) === 13 && Number(q1.cansCount) === 2, { q1 });
}

// ── 8. Fees needing collection ────────────────────────────────────────────
{
  const card = { stripeCustomerId: "cus_demo", savedPaymentMethodId: "pm_demo" };
  const pending = { inconvenienceFeePendingConfirmation: true };
  const jobs = [visit("r1", "cust-r", "2026-12-03", pending), visit("s1", "cust-s", "2026-12-03", pending)];
  const sentInvoice = { id: "inv-s", owner_id: OWNER, customerId: "cust-s", invoiced: true, invoicedAt: "2026-11-20", sentAt: "2026-11-20T16:00:00Z", status: "approved",
    lineItems: [{ id: "li1", description: "Trash can cleaning", quantity: 1, unitPrice: 30 }], subtotal: 30, tax: 1.8, total: 31.8 };
  const p = openPage({ jobs, customers: [cust("cust-r", "CustR", card), cust("cust-s", "CustS")], estimates: [sentInvoice] });
  // The fee was charged on another device since this page loaded.
  Object.assign(p.row("r1"), { inconvenienceFeeCharged: 15.9, inconvenienceFeePendingConfirmation: false });
  const rowR = p.one(el => el.key === "r1" && el.type === "div", "fee row");
  check("F1", "the fee row shows what Charge Now takes: $15.90 ($15 fee + 6% tax), not $15.00", /\$15\.90/.test(textOf(rowR.props.children)), textOf(rowR.props.children));
  charges = [];
  await p.press(p.button(/Charge Now/, rowR));
  check("F2", "Charge Now on a fee another device already charged charges nothing again", charges.length === 0, { charges, toasts: p.toasts });
  const rowS = p.one(el => el.key === "s1" && el.type === "div", "fee row S");
  await p.press(p.button(/Add to Next Invoice/, rowS));
  const inv = p.db.t.estimates.find(e => e.id === "inv-s"), own = p.db.t.estimates.filter(e => e.id !== "inv-s");
  check("F3", "Add to Next Invoice when the customer's open invoice was already sent: the sent invoice is unchanged, the fee gets an invoice of its own ($15.90)",
    inv.total === 31.8 && inv.lineItems.length === 1 && own.length === 1 && own[0].total === 15.9, { inv, own });
}

if (OLD) console.log("\n(old code: the failing checks are the audit's findings)");
done();
