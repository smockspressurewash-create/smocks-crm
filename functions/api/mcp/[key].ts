// Claude connector: the owner's own Claude (phone app, claude.ai, Claude
// Code) works the CRM with the same business tools text-Alfred has.
//
// Address: https://<app>/api/mcp/<key>. The owner makes the key in
// Settings → Alfred → "Connect your Claude" (owner-secrets-action.ts). Only
// a SHA-256 hash of it is stored (owner_secrets.claude_connector_key_hash,
// migration 0114), so the full link is shown once. Anyone holding the link
// can act as the owner, so "Turn off" or "Make a new link" kills the old one.
//
// Protocol: MCP over Streamable HTTP, JSON responses only (no event stream):
// POST a JSON-RPC message → JSON reply. Tools run through the same
// executeTool as text-Alfred, so the owner's capability switches and
// autonomy level (ask first / hold everything) apply here too.

import { OWNER_AGENT_TOOLS, runOwnerAgentTool, type OwnerAgentCtx } from "../_lib/alfredSmsAgent";
import { getOwnerSecrets } from "../_lib/ownerSecrets";

const SUPABASE_URL = "https://boaqaihymgmrhnjtiqrs.supabase.co";
const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

// Tools that make no sense from Claude: Claude picks its own model.
// AUDIT FIX (2026-12-17) — approvals, autonomy and vacation mode stay with
// the owner (app or text). Exposed here, Claude could queue an action and
// approve it itself, or switch Alfred to "manage everything", possibly
// steered by text it read in a customer message or email.
const HIDDEN_TOOLS = new Set(["switch_ai_model", "approve_pending_action", "decline_pending_action", "set_autonomy_level", "set_vacation_mode"]);

// AUDIT FIX (2026-12-17) — text-Alfred refuses more than 3 one-off texts per
// turn, but every connector call built fresh settings, so the count started
// at 0 each time and Claude could text the whole list one by one, skipping
// the draft-and-approve bulk step. Count one-off texts per business over 10
// minutes instead. Kept in this worker's memory (best effort: a cold start
// resets it), which still blocks the one-call-per-customer loop.
const DIRECT_TEXT_TOOLS = new Set(["text_customer", "text_phone_number"]);
const recentDirectTexts = new Map<string, number[]>();
const directTextsInWindow = (ownerId: string) => {
  const cut = Date.now() - 10 * 60 * 1000;
  const list = (recentDirectTexts.get(ownerId) || []).filter(t => t > cut);
  recentDirectTexts.set(ownerId, list);
  return list;
};
const READ_ONLY = /^(list_|get_|search_|filter_|find_|check_|recall$|customers_missing_info$)/;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
});
const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

export const sha256Hex = async (text: string): Promise<string> => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
};

// Returns null for "no such key", throws when the lookup itself failed, so a
// database hiccup isn't reported as a dead link (the owner would make a new
// link for nothing).
const findOwnerByKey = async (key: string, serviceRoleKey: string): Promise<string | null> => {
  if (!/^[A-Za-z0-9_-]{30,100}$/.test(key)) return null;
  const hash = await sha256Hex(key);
  const res = await fetch(`${SUPABASE_URL}/rest/v1/owner_secrets?claude_connector_key_hash=eq.${hash}&select=owner_id&limit=1`, {
    headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
  }).catch(() => null);
  if (!res?.ok) throw new Error("lookup failed");
  const rows: any = await res.json().catch(() => []);
  return Array.isArray(rows) && rows[0]?.owner_id ? rows[0].owner_id : null;
};

const buildCtx = async (env: Record<string, string>, ownerId: string, origin: string): Promise<{ ctx: OwnerAgentCtx; timeZone: string }> => {
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const authHeaders = { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` };
  const res = await fetch(`${SUPABASE_URL}/rest/v1/app_settings?owner_id=eq.${encodeURIComponent(ownerId)}&select=data&limit=1`, { headers: authHeaders });
  const rows: any = await res.json().catch(() => []);
  const data = (Array.isArray(rows) && rows[0]?.data) || {};
  const secrets = await getOwnerSecrets(ownerId, serviceRoleKey);
  const myPhone = data.myPhone || "";
  const extra = Array.isArray(data.alfredExtraPhones) ? data.alfredExtraPhones.filter((p: any) => typeof p === "string" && p.trim()) : [];
  const ctx: OwnerAgentCtx = {
    authHeaders,
    ownerId,
    companyName: data.companyName || "Crew Boss",
    twilioSid: secrets?.twilioAccountSid || "",
    twilioToken: secrets?.twilioAuthToken || "",
    twilioFrom: secrets?.twilioFromNumber || data.twilioFrom || "",
    origin,
    // "text me" goes to the owner's own phone.
    fromPhone: myPhone,
    ownerPhone: myPhone,
    googleProviderToken: data.googleProviderToken || "",
    googleRefreshToken: secrets?.googleRefreshToken || "",
    googleTokenExpiresAt: Number(data.googleTokenExpiresAt) || 0,
    myEmail: data.myEmail || data.companyEmail || "",
    alfredCapabilities: data.alfredCapabilities && typeof data.alfredCapabilities === "object" ? data.alfredCapabilities : {},
    vacationMode: data.vacationMode && typeof data.vacationMode === "object" ? data.vacationMode : undefined,
    alfredAutonomyLevel: data.alfredAutonomyLevel || undefined,
    testModeEnabled: !!data.testModeEnabled,
    ownerAuthorizedPhones: [myPhone, ...extra].filter(Boolean),
    alfredPersonality: data.alfredPersonality || "drillsergeant",
    modelKeys: secrets?.modelKeys || {},
    env,
    owmKey: data.owmKey || "",
    weatherLocation: data.weatherLocation || "",
    companyAddress: data.companyAddress || "",
    // A bulk-text draft must be at least 30 seconds old before it can be
    // sent, so Claude has to show the list to the owner and wait for a
    // yes instead of drafting and sending in one go.
    turnStartedAt: Date.now() - 30_000,
    directSendsThisTurn: 0,
  };
  const timeZone = typeof data.timeZone === "string" && data.timeZone ? data.timeZone : "America/New_York";
  (ctx as any).timeZone = timeZone;
  return { ctx, timeZone };
};

const instructions = (companyName: string, timeZone: string) => {
  const now = new Date().toLocaleString("en-US", { timeZone, dateStyle: "full", timeStyle: "short" });
  return `These tools work ${companyName}'s CrewBoss CRM as the owner: customers, jobs and the schedule, quotes, invoices, texts to customers, the crew, reminders and the calendar. Right now it is ${now} (${timeZone}).
Rules:
- Always use the tools to read or change the CRM; never guess. Only say something is done when the tool result says success. If a result has "error", tell the owner exactly what went wrong.
- Find the customer or job first (search_customers, list_jobs, get_job_details) and use real ids. If several match, ask which one.
- Never invent a customer: only create one with a name the owner gave you.
- Texting more than 2 people: prepare_bulk_text makes a draft and sends nothing. Show the owner the list and the message, wait for their reply, then send_bulk_text with their choices. A draft can't be sent in the same breath it was made.
- create_estimate does not notify the customer; send_estimate does. Payment receipts go out automatically when an invoice is marked paid.
- If a result says "awaitingApproval", it was queued for the owner's approval (their autonomy setting), not done.`;
};

type Env = Record<string, string>;

export const onRequest = async (context: { request: Request; env: Env; params: { key?: string } }) => {
  const { request, env } = context;
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: "Server is missing SUPABASE_SERVICE_ROLE_KEY." }, 500);
  if (request.method === "GET" || request.method === "DELETE") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });

  const key = String(context.params.key || "");
  let ownerId: string | null;
  try { ownerId = await findOwnerByKey(key, env.SUPABASE_SERVICE_ROLE_KEY); }
  catch { return json(rpcError(null, -32002, "CrewBoss is having trouble right now. Try again in a minute; your connector link is fine."), 503); }
  if (!ownerId) return json(rpcError(null, -32001, "This CrewBoss connector link is not valid or was turned off. Make a new one in CrewBoss Settings → Alfred → Connect your Claude."), 404);

  let body: any;
  try { body = await request.json(); } catch { return json(rpcError(null, -32700, "Parse error"), 400); }

  let built: Awaited<ReturnType<typeof buildCtx>> | null = null;
  const getCtx = async () => (built ??= await buildCtx(env, ownerId, new URL(request.url).origin));

  const handle = async (msg: any): Promise<any | null> => {
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(msg?.id, -32600, "Invalid request");
    const isNotification = msg.id === undefined || msg.id === null;
    if (isNotification) return null;
    const p = msg.params || {};
    switch (msg.method) {
      case "initialize": {
        const { ctx, timeZone } = await getCtx();
        const asked = String(p.protocolVersion || "");
        return rpcResult(msg.id, {
          protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "crewboss", title: `${ctx.companyName} CRM`, version: "1.0.0" },
          instructions: instructions(ctx.companyName, timeZone),
        });
      }
      case "ping":
        return rpcResult(msg.id, {});
      case "tools/list":
        return rpcResult(msg.id, {
          tools: OWNER_AGENT_TOOLS.filter((t: any) => !HIDDEN_TOOLS.has(t.name)).map((t: any) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.input_schema || { type: "object", properties: {} },
            annotations: READ_ONLY.test(t.name) ? { readOnlyHint: true } : { readOnlyHint: false },
          })),
        });
      case "tools/call": {
        const name = String(p.name || "");
        if (HIDDEN_TOOLS.has(name) || !OWNER_AGENT_TOOLS.some((t: any) => t.name === name)) {
          return rpcError(msg.id, -32602, `Unknown tool: ${name}`);
        }
        const { ctx } = await getCtx();
        let out: any;
        const isDirectText = DIRECT_TEXT_TOOLS.has(name);
        if (isDirectText) ctx.directSendsThisTurn = directTextsInWindow(ownerId).length;
        try {
          out = await runOwnerAgentTool(ctx, name, p.arguments && typeof p.arguments === "object" ? p.arguments : {});
        } catch (e: any) {
          out = { error: e?.message || "Tool failed" };
        }
        if (isDirectText && !(out && typeof out === "object" && out.error)) directTextsInWindow(ownerId).push(Date.now());
        const isError = !!(out && typeof out === "object" && out.error);
        return rpcResult(msg.id, {
          content: [{ type: "text", text: typeof out === "string" ? out : JSON.stringify(out) }],
          isError,
        });
      }
      case "resources/list":
        return rpcResult(msg.id, { resources: [] });
      case "prompts/list":
        return rpcResult(msg.id, { prompts: [] });
      default:
        return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
    }
  };

  if (Array.isArray(body)) {
    // One at a time (not in parallel), so the one-off text limit above counts
    // each call in a batch before the next one runs.
    const replies: any[] = [];
    for (const m of body) { const r = await handle(m); if (r !== null) replies.push(r); }
    return replies.length ? json(replies) : new Response(null, { status: 202 });
  }
  const reply = await handle(body);
  return reply === null ? new Response(null, { status: 202 }) : json(reply);
};
