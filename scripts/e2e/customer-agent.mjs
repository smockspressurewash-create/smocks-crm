// The customer-facing Alfred (functions/api/_lib/alfredCustomerAgent.ts)
// against a fake Supabase, a fake Twilio and a scripted fake Claude —
// nothing real is contacted, all demo data:
//   - "ask first" reschedule saves a request + texts the owner, moves nothing
//   - a switch that's off: the tool isn't offered, and a forced call does nothing
//   - "on its own" skip moves a repeating stop to its next date + FYI
//   - an "on its own" move whose save comes back empty is NOT told "done"
//   - a $0 price is never quoted
//   - every model down → owner gets the text, customer gets a holding reply
//   - the last texts with the customer are sent as context
//   node scripts/e2e/customer-agent.mjs
import { build } from "esbuild";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";

const api = path.resolve("functions/api").split(path.sep).join("/");
const out = path.join(os.tmpdir(), "customer-agent-" + Date.now() + ".mjs");
await build({ stdin: { contents: `export * from "${api}/_lib/alfredCustomerAgent.ts"; export * from "./src/lib/alfredCustomerPerms.ts";`, resolveDir: path.resolve("."), loader: "ts" }, bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
const mod = await import(pathToFileURL(out).href);

const today = mod.businessToday("America/New_York");
const addDays = (ymd, n) => { const d = new Date(ymd + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const customer = { id: "cust-1", firstName: "Avery", lastName: "Demo", phone: "+15555551000" };
let db, sent, calls, script, failModels, emptyPatch;
const reset = () => {
  db = {
    jobs: [{ id: "job-1", customerId: "cust-1", title: "Trash can cleaning", serviceCategory: "trash_can", status: "scheduled", scheduledDate: addDays(today, 2), scheduledTime: "", isRecurring: true, recurringMode: "weeks", recurringInterval: 4, tags: [], commLog: [] }],
    services: [{ name: "Trash can cleaning", price: 30, description: "" }, { name: "Roof wash", price: 0 }],
    pending: [], patches: [],
    threads: [{ customer_id: "cust-1", messages: [
      { id: "m1", dir: "in", body: "Can you move my cleaning?", ts: Date.now() - 600000 },
      { id: "m2", dir: "out", body: "Sure, what day works?", ts: Date.now() - 500000, via: "alfred" },
    ] }],
  };
  sent = []; calls = []; script = []; failModels = false; emptyPatch = false;
};
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url)); const m = (init.method || "GET").toUpperCase();
  const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
  if (u.hostname === "api.anthropic.com") {
    const body = JSON.parse(init.body); calls.push(body);
    if (failModels) return j({ error: "overloaded" }, 529);
    const next = script.shift() || { text: "Okay!" };
    if (next.tool) return j({ content: [{ type: "tool_use", id: "tu" + calls.length, name: next.tool, input: next.input || {} }], stop_reason: "tool_use" });
    return j({ content: [{ type: "text", text: next.text }], stop_reason: "end_turn" });
  }
  if (u.hostname === "api.twilio.com") {
    if (u.pathname.endsWith("/Messages.json")) { const p = new URLSearchParams(init.body); sent.push({ to: p.get("To"), body: p.get("Body") }); return j({ sid: "SM1" }, 201); }
    return j({ sid: "AC1" });
  }
  const p = u.pathname.replace("/rest/v1/", "");
  if (p === "rpc/find_or_create_inbox_thread") return j("ok");
  if (p === "inbox_threads") return j(db.threads);
  if (p === "services") return j(db.services);
  if (p === "jobs" && m === "GET") {
    const gte = (u.searchParams.get("scheduledDate") || "").replace("gte.", "");
    return j(db.jobs.filter(x => !gte || x.scheduledDate >= gte));
  }
  if (p === "jobs" && m === "PATCH") {
    const id = (u.searchParams.get("id") || "").replace("eq.", ""); const b = JSON.parse(init.body);
    db.patches.push({ id, b });
    if (emptyPatch) return j([]);
    const row = db.jobs.find(x => x.id === id); if (row) Object.assign(row, b);
    return j(row ? [row] : []);
  }
  if (p === "alfred_pending_actions" && m === "POST") { const b = JSON.parse(init.body); db.pending.push(b); return j([b], 201); }
  if (p === "estimates") return j([]);
  return j([]);
};

const ctxFor = (perms) => ({ authHeaders: {}, ownerId: "own1", companyName: "Demo Cleaning Co", twilioSid: "AC1", twilioToken: "t", twilioFrom: "+15555550100", ownerPhone: "+15555550101", perms, timeZone: "America/New_York", origin: "https://demo.test" });
const keys = { claude: "test-key" };
const results = {};

// 1. Ask-first reschedule.
reset();
script = [{ tool: "propose_reschedule", input: { requestedDate: addDays(today, 5) } }, { text: "I've asked Will and will confirm shortly!" }];
let reply = await mod.runAlfredCustomerAgent(ctxFor(mod.DEFAULT_CUSTOMER_PERMS), customer, keys, ["claude"], "Friday please");
results.askSavesRequest = db.pending.length === 1 && db.pending[0].kind === "reschedule" && db.pending[0].proposed.toDate === addDays(today, 5);
results.askTextsOwner = sent.some(s => s.to === "+15555550101" && /RESCHEDULE REQUEST/.test(s.body));
results.askMovesNothing = db.patches.length === 0 && db.jobs[0].scheduledDate === addDays(today, 2);
results.askToolResultSaysWait = JSON.stringify(calls[1].messages.at(-1)).includes("waitingOnOwner");
results.historySent = calls[0].messages.length === 3 && calls[0].messages[0].content === "Can you move my cleaning?" && calls[0].messages[1].role === "assistant";
results.dateInPrompt = calls[0].system.includes(today);
results.replyReturned = reply === "I've asked Will and will confirm shortly!";

// 2. Switch off: not offered; forced call refused, nothing written.
reset();
script = [{ tool: "propose_reschedule", input: { requestedDate: addDays(today, 5) } }, { text: "Will will get back to you." }];
await mod.runAlfredCustomerAgent(ctxFor({ ...mod.DEFAULT_CUSTOMER_PERMS, reschedule: "off", pricing: false }), customer, keys, ["claude"], "move me to Friday");
const offered = calls[0].tools.map(t => t.name);
results.offToolHidden = !offered.includes("propose_reschedule") && !offered.includes("get_service_pricing") && offered.includes("hand_off_to_owner");
results.offForcedCallRefused = db.pending.length === 0 && db.patches.length === 0 && JSON.stringify(calls[1].messages.at(-1)).includes("notAllowed");

// 3. Skip on its own: repeating stop moves 4 weeks on.
reset();
script = [{ tool: "skip_visit", input: {} }, { text: "Skipped!" }];
await mod.runAlfredCustomerAgent(ctxFor({ ...mod.DEFAULT_CUSTOMER_PERMS, skip: "auto" }), customer, keys, ["claude"], "skip my next one");
results.autoSkipMoves = db.patches.length === 1 && db.jobs[0].scheduledDate === addDays(addDays(today, 2), 28);
results.autoSkipFyi = sent.some(s => s.to === "+15555550101" && /FYI/.test(s.body) && /skipped/.test(s.body));

// 4. Auto move whose save comes back empty is not "done".
reset(); emptyPatch = true;
script = [{ tool: "propose_reschedule", input: { requestedDate: addDays(today, 6) } }, { text: "Passed to Will." }];
await mod.runAlfredCustomerAgent(ctxFor({ ...mod.DEFAULT_CUSTOMER_PERMS, reschedule: "auto" }), customer, keys, ["claude"], "move to next week");
const r4 = JSON.stringify(calls[1].messages.at(-1));
results.emptySaveNotDone = !r4.includes('done\\":true') && r4.includes("Couldn't move it");
results.emptySaveWarnsOwner = sent.some(s => s.to === "+15555550101" && /couldn't save/.test(s.body));

// 5. A $0 price is never a price.
reset();
script = [{ tool: "get_service_pricing", input: { serviceName: "roof wash" } }, { text: "Will will send a quote." }];
await mod.runAlfredCustomerAgent(ctxFor(mod.DEFAULT_CUSTOMER_PERMS), customer, keys, ["claude"], "how much for a roof wash");
results.zeroPriceRefused = JSON.stringify(calls[1].messages.at(-1)).includes("No price on file");

// 6. Every model down.
reset(); failModels = true;
reply = await mod.runAlfredCustomerAgent(ctxFor(mod.DEFAULT_CUSTOMER_PERMS), customer, keys, ["claude"], "hello?");
results.modelsDownOwnerTold = sent.some(s => s.to === "+15555550101" && /couldn't answer/.test(s.body));
results.modelsDownHoldingReply = /Will will get back to you/.test(reply || "");

// 7. Perms resolution: legacy owner flag still counts; panel value wins.
results.legacyFlag = mod.resolveCustomerPerms({ alfredAutoApproveReschedules: true }).reschedule === "auto";
results.panelWins = mod.resolveCustomerPerms({ alfredAutoApproveReschedules: true, alfredCustomerAgent: { perms: { reschedule: "off" } } }).reschedule === "off";

console.log(JSON.stringify(results, null, 1));
const ok = Object.values(results).every(Boolean);
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
