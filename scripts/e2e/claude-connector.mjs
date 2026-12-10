// "Connect your Claude" (functions/api/mcp/[key].ts + owner-secrets-action.ts)
// against a fake Supabase — nothing real is contacted, all demo data:
//   - a made link works; the stored value is only a hash of the key
//   - a wrong or turned-off key gets 404 and touches no data
//   - initialize / notifications / tools/list / tools/call speak MCP JSON-RPC
//   - switch_ai_model is not offered; read tools are marked read-only
//   - a tool call returns the CRM's real rows; a tool error comes back isError
//   - "ask first" autonomy queues a text instead of sending it
//   - a manager can't make the link
//   node scripts/e2e/claude-connector.mjs
import { build } from "esbuild";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";

const api = path.resolve("functions/api").split(path.sep).join("/");
const out = path.join(os.tmpdir(), "claude-connector-" + Date.now() + ".mjs");
await build({
  stdin: { contents: `export { onRequest as mcp } from "${api}/mcp/[key].ts"; export { onRequestPost as secrets } from "${api}/owner-secrets-action.ts";`, resolveDir: path.resolve("."), loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error",
});
const mod = await import(pathToFileURL(out).href);

const OWNER = "owner-demo-1";
let db, role, sms;
const reset = () => {
  db = {
    owner_secrets: [],
    app_settings: [{ owner_id: OWNER, data: { companyName: "Demo Wash Co", myPhone: "+15555550100", timeZone: "America/New_York", alfredAutonomyLevel: "manage_everything" } }],
    jobs: [{ id: "job-1", owner_id: OWNER, title: "House wash", customerName: "Avery Demo", status: "scheduled", scheduledDate: "2026-12-12", scheduledTime: "10:00" }],
    customers: [{ id: "cust-1", owner_id: OWNER, firstName: "Avery", lastName: "Demo", phone: "+15555551000" }],
    alfred_pending_actions: [],
  };
  role = "owner"; sms = [];
};
const eqFilter = (u, rows) => {
  let r = rows;
  for (const [k, v] of u.searchParams) {
    if (typeof v === "string" && v.startsWith("eq.")) r = r.filter(x => String(x[k]) === decodeURIComponent(v.slice(3)));
  }
  return r;
};
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url)); const m = (init.method || "GET").toUpperCase();
  const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
  if (u.hostname.includes("twilio")) { sms.push(String(init.body || "")); return j({ sid: "SM1" }); }
  if (u.pathname === "/auth/v1/user") return j({ id: "user-1" });
  const t = u.pathname.replace("/rest/v1/", "");
  if (t === "employees") return j([{ owner_id: OWNER, role }]);
  if (t === "owner_secrets" && m === "POST") {
    const b = JSON.parse(init.body);
    const ex = db.owner_secrets.find(r => r.owner_id === b.owner_id);
    if (ex) Object.assign(ex, b); else db.owner_secrets.push({ ...b });
    return new Response(null, { status: 201 });
  }
  if (db[t] && m === "GET") return j(eqFilter(u, db[t]));
  if (db[t] && m === "POST") { const b = JSON.parse(init.body); db[t].push(...(Array.isArray(b) ? b : [b])); return new Response(null, { status: 201 }); }
  if (db[t]) return j([]);
  return j([]);
};

const env = { SUPABASE_SERVICE_ROLE_KEY: "service-demo" };
const secrets = async (action) => {
  const req = new Request("https://demo.example/api/owner-secrets-action", { method: "POST", headers: { Authorization: "Bearer user-token", "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
  const res = await mod.secrets({ request: req, env });
  return { status: res.status, body: await res.json() };
};
const rpc = async (key, body, method = "POST") => {
  const req = new Request(`https://demo.example/api/mcp/${key}`, { method, headers: { "Content-Type": "application/json" }, body: method === "POST" ? JSON.stringify(body) : undefined });
  const res = await mod.mcp({ request: req, env, params: { key } });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

let pass = 0, fail = 0;
const check = (name, ok, extra) => { if (ok) { pass++; console.log("  ok  " + name); } else { fail++; console.log("  FAIL " + name + (extra ? " — " + JSON.stringify(extra).slice(0, 300) : "")); } };

reset();
const made = await secrets("create_claude_connector");
check("owner makes a link", made.status === 200 && /^https:\/\/demo\.example\/api\/mcp\/[A-Za-z0-9_-]{40,}$/.test(made.body.url), made.body);
const key = made.body.url.split("/").pop();
check("only a hash is stored", db.owner_secrets[0].claude_connector_key_hash?.length === 64 && !JSON.stringify(db.owner_secrets).includes(key));
const st = await secrets("claude_connector_status");
check("status says connected", st.body.connected === true, st.body);

const init = await rpc(key, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
check("initialize answers", init.status === 200 && init.body.result.protocolVersion === "2025-06-18" && init.body.result.capabilities.tools && /Demo Wash Co/.test(init.body.result.instructions), init.body);
const old = await rpc(key, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
check("unknown version gets a supported one", old.body.result.protocolVersion === "2025-06-18");
const note = await rpc(key, { jsonrpc: "2.0", method: "notifications/initialized" });
check("notification gets 202", note.status === 202 && note.body === null);
const list = await rpc(key, { jsonrpc: "2.0", id: 3, method: "tools/list" });
const tools = list.body.result.tools;
check("tools listed", tools.length > 50 && tools.every(t => t.name && t.inputSchema?.type === "object"), tools.length);
check("switch_ai_model hidden", !tools.some(t => t.name === "switch_ai_model"));
check("list_jobs read-only, text_customer not", tools.find(t => t.name === "list_jobs").annotations.readOnlyHint === true && tools.find(t => t.name === "text_customer").annotations.readOnlyHint === false);
const call = await rpc(key, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "list_jobs", arguments: { status: "all" } } });
check("tools/call returns CRM rows", call.status === 200 && call.body.result.isError === false && /House wash|job-1/.test(call.body.result.content[0].text), call.body);
const bad = await rpc(key, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "switch_ai_model", arguments: {} } });
check("hidden tool refused", bad.body.error?.code === -32602);
const unknown = await rpc(key, { jsonrpc: "2.0", id: 6, method: "nope" });
check("unknown method -32601", unknown.body.error?.code === -32601);
const batch = await rpc(key, [{ jsonrpc: "2.0", id: 7, method: "ping" }, { jsonrpc: "2.0", method: "notifications/x" }]);
check("batch works", Array.isArray(batch.body) && batch.body.length === 1 && batch.body[0].id === 7);
const get = await rpc(key, null, "GET");
check("GET is 405", get.status === 405);

db.app_settings[0].data.alfredAutonomyLevel = "ask_first";
const queued = await rpc(key, { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "text_customer", arguments: { customerName: "Avery Demo", message: "Running 10 min late" } } });
const qText = queued.body.result?.content?.[0]?.text || "";
check("ask-first queues the text, sends nothing", /awaitingApproval/.test(qText) && sms.length === 0 && db.alfred_pending_actions.length === 1, qText);

const wrong = await rpc("x".repeat(43), { jsonrpc: "2.0", id: 9, method: "tools/list" });
check("wrong key 404", wrong.status === 404 && !wrong.body.result);

const newer = await secrets("create_claude_connector");
const oldKeyNow = await rpc(key, { jsonrpc: "2.0", id: 10, method: "tools/list" });
check("new link kills the old one", oldKeyNow.status === 404);
const newKey = newer.body.url.split("/").pop();
const off = await secrets("revoke_claude_connector");
const afterOff = await rpc(newKey, { jsonrpc: "2.0", id: 11, method: "tools/list" });
check("turn off kills the link", off.body.connected === false && afterOff.status === 404);

role = "manager";
const mgr = await secrets("create_claude_connector");
check("manager can't make a link", mgr.status === 403);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
