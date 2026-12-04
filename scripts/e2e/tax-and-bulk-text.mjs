// node scripts/e2e/tax-and-bulk-text.mjs — plain-function checks, nothing
// real contacted, demo data only:
//   Sales tax (lib/salesTax.ts)
//   - a trash can job priced without tax shows/invoices with the business rate
//   - "trash cans: no sales tax" and a job with tax off stay untaxed
//   - unsent unpaid invoices without tax are found; sent / viewed / paid /
//     part-paid / already-taxed / job-invoice-sent ones are left alone
//   Alfred bulk text (lib/alfredBulkText.ts)
//   - a draft made this same reply can't be sent; the one the owner saw can
//   - a re-draft of the same text to the same people sends the seen one
//   - the Send button's draft goes out without a "seen" check
//   - each person's result is counted, failures keep the reason, every sent
//     text is saved to the Inbox, Testing Mode is not counted as sent
//   - "Executing ... right now!" with no send behind it is replaced with
//     "Nothing has been sent yet"; a real send gets its real numbers
import { build } from "esbuild";
import path from "node:path";
import os from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const out = path.join(os.tmpdir(), "tax-bulk-" + Date.now() + ".mjs");
const lib = path.join(repo, "src/lib").split(path.sep).join("/");
const fakeSupabase = {
  name: "fake-supabase",
  setup(b) {
    b.onResolve({ filter: /\/supabase$/ }, a => (a.importer.includes(path.join("src", "lib")) || a.importer.includes("src/lib") ? { path: "fake-supabase", namespace: "fake" } : null));
    b.onLoad({ filter: /.*/, namespace: "fake" }, () => ({
      contents: `export const supabase = {}; export const clearLocalAuthSession = () => {}; export const isPublicCustomerHash = () => false; export const getStoredGoogleConnection = () => null; export const setStoredGoogleToken = () => {}; export const fetchOwnerGoogleToken = async () => null;`,
      loader: "js",
    }));
  },
};
await build({
  stdin: { contents: `export * from "${lib}/salesTax.ts"; export * from "${lib}/alfredBulkText.ts";`, resolveDir: repo, loader: "ts" },
  bundle: true, format: "esm", platform: "browser", outfile: out, logLevel: "error", plugins: [fakeSupabase],
  define: { "import.meta.env.VITE_SUPABASE_URL": '"https://x.supabase.co"', "import.meta.env.VITE_SUPABASE_ANON_KEY": '"anon"' },
});
const store = new Map();
globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k), clear: () => store.clear() };
globalThis.window = globalThis.window || { location: { hash: "", origin: "http://x", pathname: "/" }, addEventListener() {}, confirm: () => true };
const m = await import(pathToFileURL(out).href);

let pass = 0, fail = 0;
const check = (name, ok, ev) => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || ev === undefined ? "" : "\n   " + JSON.stringify(ev).slice(0, 600)}`); };

// ── Sales tax ────────────────────────────────────────────────────────────────
const settings = { taxRate: 6 };
const trashJob = { id: "j1", customerId: "c1", serviceCategory: "trash_can", amount: 70, status: "completed" };
const p = m.jobPriceWithTax(trashJob, settings);
check("trash can job $70 with no tax shows $74.20", p.total === 74.2 && p.tax === 4.2, p);
check("trash cans with tax switched off stay $70", m.jobPriceWithTax(trashJob, { taxRate: 6, trashCanTaxOn: false }).total === 70);
check("a job with tax turned off (taxRate 0) stays $65", m.jobPriceWithTax({ ...trashJob, amount: 65, taxRate: 0 }, settings).total === 65);
check("a job already taxed isn't taxed twice", m.jobPriceWithTax({ ...trashJob, amount: 74.2, tax: 4.2, taxRate: 6 }, settings).total === 74.2);

const inv = (o) => ({ id: o.id, customerId: o.customerId || "c1", invoiced: true, subtotal: 70, discount: 0, tax: 0, total: 70, invoicedAt: "2026-12-01", ...o });
const jobs = [
  { id: "jA", customerId: "c1", serviceCategory: "trash_can", amount: 70 },
  { id: "jB", customerId: "c2", serviceCategory: "trash_can", amount: 65, invoiceSentAt: "2026-12-01" },
  { id: "jC", customerId: "c3", amount: 65, taxRate: 0 },
  { id: "jD", customerId: "c4", amount: 200 },
];
const estimates = [
  inv({ id: "unsent", jobId: "jA" }),
  inv({ id: "unsent-65", jobId: "jD", customerId: "c4", subtotal: 65, total: 65 }),
  inv({ id: "sentAt", sentAt: "2026-12-02" }),
  inv({ id: "viewed", viewed: true }),
  inv({ id: "paid", paidAt: "2026-12-02" }),
  inv({ id: "partial", partialPaid: 20 }),
  inv({ id: "taxed", tax: 4.2, total: 74.2 }),
  inv({ id: "job-sent", jobId: "jB", customerId: "c2" }),
  inv({ id: "job-tax-off", jobId: "jC", customerId: "c3" }),
  inv({ id: "deleted", deletedAt: "2026-12-03" }),
  { id: "quote", customerId: "c1", invoiced: false, subtotal: 70, total: 70, tax: 0 },
  inv({ id: "standalone", standalone: true, customerId: "c9", subtotal: 100, discount: 10, total: 90 }),
];
const fixes = m.unsentInvoicesMissingTax(estimates, jobs, settings);
const ids = fixes.map(f => f.id).sort();
check("only unsent, unpaid, untaxed invoices are offered", JSON.stringify(ids) === JSON.stringify(["standalone", "unsent", "unsent-65"]), ids);
const f70 = fixes.find(f => f.id === "unsent");
check("$70 invoice → $74.20 (6%)", f70 && f70.tax === 4.2 && f70.total === 74.2 && f70.before === 70, f70);
const f65 = fixes.find(f => f.id === "unsent-65");
check("$65 invoice → $68.90", f65 && f65.tax === 3.9 && f65.total === 68.9, f65);
const fs = fixes.find(f => f.id === "standalone");
check("tax goes on the price after discount ($90 → $95.40)", fs && fs.tax === 5.4 && fs.total === 95.4, fs);
check("trash cans with tax off: their invoices aren't offered", !m.unsentInvoicesMissingTax(estimates, jobs, { taxRate: 6, trashCanTaxOn: false }).some(f => f.id === "unsent"));
// An old invoice with no job link, for a customer whose job was marked "invoice sent" that day.
const orphan = [inv({ id: "orphan", customerId: "c2" })];
check("old invoice with no job link whose job was sent the same day is left alone", m.unsentInvoicesMissingTax(orphan, jobs, settings).length === 0);
check("business rate is used (7%)", m.unsentInvoicesMissingTax([inv({ id: "r7" })], [], { taxRate: 7 })[0]?.tax === 4.9);

// ── Alfred bulk text ─────────────────────────────────────────────────────────
const recips = Array.from({ length: 5 }, (_, i) => ({ n: i + 1, customerId: "cust-" + (i + 1), name: "Demo Customer " + (i + 1), firstName: "Demo" + (i + 1), phone: "+1555555010" + i }));
const turnStart = 1_000_000;
const seen = { id: "d-seen", message: "Hi {{first_name}}, trash day moves to Friday this week.", recipients: recips, createdAt: turnStart - 60_000 };
const fresh = { id: "d-fresh", message: "Different wording", recipients: recips, createdAt: turnStart + 5 };
const twin = { id: "d-twin", message: seen.message, recipients: [...recips].reverse(), createdAt: turnStart + 5 };

let r = m.pickDraftForSend([fresh], "d-fresh", turnStart);
check("a draft made in this same reply is refused", "error" in r && /hasn't seen/.test(r.error), r);
r = m.pickDraftForSend([seen], "d-seen", turnStart);
check("the draft the owner saw can be sent", r.draft?.id === "d-seen", r);
r = m.pickDraftForSend([seen, twin], "d-twin", turnStart);
check("a re-draft of the same text to the same people sends the one the owner saw", r.draft?.id === "d-seen", r);
r = m.pickDraftForSend([seen, fresh], "made-up-id", turnStart);
check("a made-up id while a different new draft exists is refused (unclear which)", "error" in r, r);
r = m.pickDraftForSend([seen], "made-up-id", turnStart);
check("a made-up id uses the draft the owner saw", r.draft?.id === "d-seen", r);
r = m.pickDraftForSend([], "x", turnStart);
check("no draft at all → error that says nothing was sent", "error" in r && /Nothing was sent/.test(r.error), r);
r = m.pickDraftForSend([fresh], undefined, turnStart, "d-fresh");
check("the Send button sends its draft right away", r.draft?.id === "d-fresh", r);

const inbox = [];
const sends = [];
const summary = await m.sendBulkDraft(seen, m.chooseRecipients(seen, [], [5]), {
  send: async (phone, body) => {
    sends.push({ phone, body });
    if (phone.endsWith("01")) throw new Error("Twilio error 21211: invalid number");
    if (phone.endsWith("02")) return { testMode: true };
    return { sid: "SM" + phone.slice(-3) };
  },
  logInbox: async (rr, body) => { inbox.push({ customerId: rr.customerId, body }); return rr.n !== 4; },
  concurrency: 2,
});
check("excluded #5 is not texted", !sends.some(s => s.phone.endsWith("04")) && sends.length === 4, sends);
check("per-person counts: 2 sent, 1 failed, 1 Testing Mode, 1 skipped", summary.sent === 2 && summary.failed === 1 && summary.testMode === 1 && summary.skipped === 1, summary);
check("failed person keeps the reason", summary.results.find(x => x.n === 2)?.error?.includes("21211"), summary.results);
check("every text that went out was saved to the Inbox (not the failed or test ones)", inbox.length === 2 && inbox.every(i => ["cust-1", "cust-4"].includes(i.customerId)), inbox);
check("{{first_name}} is filled in", sends[0].body.startsWith("Hi Demo1,"), sends[0]);
check("an Inbox save that failed is counted", summary.notInInbox === 1, summary);
const report = m.bulkSendReport(summary);
check("report gives real numbers and the failure", /Sent 2 of 4 texts/.test(report) && /Failed \(1\): 2\. Demo Customer 2/.test(report) && /Testing Mode/.test(report), report);
const zero = await m.sendBulkDraft(seen, recips.slice(0, 2), { send: async () => { throw new Error("Couldn't reach the CrewBoss text server"); }, logInbox: async () => true });
check("all failed → report says nothing was sent", /^Nothing was sent/.test(m.bulkSendReport(zero)) && zero.sent === 0, m.bulkSendReport(zero));

// Reply guard — Will's exact case.
const claim = "Executing the deployment to all 36 clients right now!";
let g = m.guardBulkReply(claim, [], 1);
check("'Executing ... right now!' with no send is replaced", /^Nothing has been sent yet/.test(g) && !/Executing/.test(g), g);
g = m.guardBulkReply("Done! The text has been sent to all 36 customers.", [{ tool: "send_bulk_text", result: { error: "Refused: this draft was made in this same reply, so the owner hasn't seen it." } }], 1);
check("a refused send can't be reported as sent", /^Nothing has been sent yet/.test(g) && /this draft was made/.test(g), g);
g = m.guardBulkReply("Sent! Texts went out to everyone.", [{ tool: "send_bulk_text", result: { success: true, sent: 35, failed: 1, report: "Sent 35 of 36 texts. They're in the Inbox.\nFailed (1): 7. Demo Customer 7 (invalid number)" } }], 0);
check("a real send shows its real numbers", /Sent 35 of 36 texts/.test(g) && /Failed \(1\)/.test(g), g);
g = m.guardBulkReply("I've drafted it. Nothing has been sent yet — here are the 36 people. Reply 'send all' or tap Send.", [{ tool: "notify_all_customers", result: { success: true, draftId: "d1" } }], 1);
check("an honest draft reply is left alone", g.startsWith("I've drafted it."), g);
g = m.guardBulkReply("The draft wasn't executed, so nothing went out.", [], 1);
check("a negative statement isn't treated as a claim", g.startsWith("The draft wasn't executed"), g);
g = m.guardBulkReply("Job scheduled for Friday, all done!", [{ tool: "schedule_job", result: { success: true } }], 0);
check("replies with no bulk text involved are untouched", g === "Job scheduled for Friday, all done!", g);
g = m.guardBulkReply("Approved and sent!", [{ tool: "approve_pending_action", result: { success: true, approved: true, result: { success: true, sent: 3, failed: 0, report: "Sent 3 of 3 texts." } } }], 0);
check("an approved queued send also reports real numbers", /Sent 3 of 3 texts/.test(g), g);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
