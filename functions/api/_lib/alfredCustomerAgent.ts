// alfredCustomerAgent.ts — a deliberately SMALL, separate agent for texts
// FROM a customer Alfred is allowed to answer (customers."alfredAutoRespond"
// on, or vacation front-desk mode). This is NOT the owner-facing agent
// (alfredSmsAgent.ts) with a different persona — it is a distinct, much
// narrower tool set on purpose:
//
//   - It can only ever read/act on THIS ONE customer's own records (matched
//     by their verified inbound phone number) — never search other
//     customers, never see other people's jobs, never see business-wide
//     financials. No tool takes a customerName/customerId the model could
//     substitute.
//   - What it may do is set by the owner in Settings → Alfred for customers
//     (app_settings.data.alfredCustomerAgent.perms, see
//     src/lib/alfredCustomerPerms.ts). A tool the owner turned off is not
//     even offered to the model, and executeTool checks again.
//   - "Ask first" actions create an alfred_pending_actions row and text the
//     owner; the owner resolves them through their own Alfred
//     (approve_customer_request / decline_customer_request).
//   - Anything it can't answer goes to hand_off_to_owner, which texts the
//     owner — it never guesses a price, a date or a business decision.

import { twilioAccountSid } from "./twilioAccount";
import { effectiveModel } from "./modelOverrides";
import { stripMarkdownForSms } from "./textFormat";
import { skipVisitPlan } from "../../../src/lib/skipVisit";
import { DEFAULT_CUSTOMER_PERMS, type AlfredCustomerPerms } from "../../../src/lib/alfredCustomerPerms";

const SUPABASE_URL = "https://boaqaihymgmrhnjtiqrs.supabase.co";
const SMS_MODELS: Record<string, { provider: string; modelId: string; endpoint: string; maxTokens: number }> = {
  claude: { provider: "anthropic", modelId: "claude-sonnet-5-5", endpoint: "https://api.anthropic.com/v1/messages", maxTokens: 350 },
  openai: { provider: "openai-compat", modelId: "gpt-4o", endpoint: "https://api.openai.com/v1/chat/completions", maxTokens: 350 },
  gemini: { provider: "google", modelId: "gemini-2.5-flash", endpoint: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent", maxTokens: 350 },
  groq: { provider: "openai-compat", modelId: "openai/gpt-oss-120b", endpoint: "https://api.groq.com/openai/v1/chat/completions", maxTokens: 350 },
  mistral: { provider: "openai-compat", modelId: "mistral-large-latest", endpoint: "https://api.mistral.ai/v1/chat/completions", maxTokens: 350 },
  nvidia_kimi: { provider: "openai-compat", modelId: "deepseek-ai/deepseek-v4.1-flash", endpoint: "https://integrate.api.nvidia.com/v1/chat/completions", maxTokens: 350 },
  openrouter: { provider: "openai-compat", modelId: "openrouter/free", endpoint: "https://openrouter.ai/api/v1/chat/completions", maxTokens: 350 },
  cerebras: { provider: "openai-compat", modelId: "gpt-oss-120b", endpoint: "https://api.cerebras.ai/v1/chat/completions", maxTokens: 350 },
  nvidia_nemotron: { provider: "openai-compat", modelId: "nvidia/nemotron-3.5-lightning-30b-a3b", endpoint: "https://integrate.api.nvidia.com/v1/chat/completions", maxTokens: 350 },
  nvidia_muse: { provider: "openai-compat", modelId: "meta/muse-glimmer-30b", endpoint: "https://integrate.api.nvidia.com/v1/chat/completions", maxTokens: 350 },
  nvidia_deepseek_r1: { provider: "openai-compat", modelId: "moonshotai/kimi-k2.6", endpoint: "https://integrate.api.nvidia.com/v1/chat/completions", maxTokens: 350 },
  nvidia_qwen: { provider: "openai-compat", modelId: "nvidia/nemotron-3-super-120b-a12b", endpoint: "https://integrate.api.nvidia.com/v1/chat/completions", maxTokens: 350 },
};
const DEFAULT_PRIORITY = ["claude", "openai", "gemini", "groq", "mistral"];

export type CustomerAgentCtx = {
  authHeaders: Record<string, string>;
  ownerId: string | null;
  companyName: string;
  twilioSid?: string;
  twilioToken?: string;
  twilioFrom?: string;
  ownerPhone: string; // where requests, hand-offs and FYIs get texted
  // What the owner allows (Settings → Alfred for customers). Missing =
  // the safe defaults: answer questions, ask first for every change.
  perms?: AlfredCustomerPerms;
  timeZone?: string; // business time zone, for "today" and "Friday"
  origin?: string;   // app URL, for pay links
};
type Ctx = CustomerAgentCtx;

const sbGet = async (ctx: Ctx, path: string): Promise<any[]> => {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: ctx.authHeaders });
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
};

const ownerScope = (ctx: Ctx) => (ctx.ownerId ? `&owner_id=eq.${encodeURIComponent(ctx.ownerId)}` : "");
const permsOf = (ctx: Ctx): AlfredCustomerPerms => ctx.perms || DEFAULT_CUSTOMER_PERMS;

// Today in the business's own time zone. The server runs on UTC, so after
// 7-8pm Eastern a plain toISOString() date was already "tomorrow" — "are you
// coming today?" then looked at the wrong day.
export const businessToday = (timeZone?: string): string => {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
};
const weekdayName = (ymd: string) => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][new Date(ymd + "T12:00:00Z").getUTCDay()] || "";
const custName = (c: any) => `${c?.firstName || ""} ${c?.lastName || ""}`.trim() || c?.phone || "A customer";
const isTrashJob = (j: any) => j?.serviceCategory === "trash_can" || j?.serviceCategory === "trashcan" || !!j?.isTrashCan;
const visitLabel = (j: any) => isTrashJob(j) ? "trash can cleaning" : (j?.title || "cleaning");

// Writes with return=representation and checks rows came back — an
// RLS-filtered or wrong-id PATCH returns 200 with zero rows, and the
// customer must never be told "done" when nothing changed.
const sbWrite = async (ctx: Ctx, method: "POST" | "PATCH", path: string, body: unknown): Promise<{ ok: boolean; error?: string }> => {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      method, headers: { ...ctx.authHeaders, "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(body),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status} ${(await res.text().catch(() => "")).slice(0, 160)}` };
    const rows = await res.json().catch(() => []);
    if (!Array.isArray(rows) || rows.length === 0) return { ok: false, error: "no rows changed" };
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || "write failed" };
  }
};

const sendSms = async (ctx: Ctx, toPhone: string, bodyRaw: string): Promise<boolean> => {
  if (!ctx.twilioSid || !ctx.twilioToken || !ctx.twilioFrom || !toPhone) return false;
  // Same markdown-stripping fix as alfredSmsAgent.ts's sendSms — a customer
  // getting literal **asterisks** reads worse than an owner would tolerate.
  const body = stripMarkdownForSms(bodyRaw);
  const auth = `Basic ${btoa(`${ctx.twilioSid}:${ctx.twilioToken}`)}`;
  const params = new URLSearchParams({ To: toPhone, From: ctx.twilioFrom, Body: body });
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${await twilioAccountSid(ctx.twilioSid, ctx.twilioToken)}/Messages.json`, {
    method: "POST", headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" }, body: params.toString(),
  }).catch(() => null);
  if (!res || !res.ok) { console.error("[AlfredCustomerAgent] SMS send failed:", res ? await res.text().catch(() => "") : "network"); return false; }
  // Log it in the Inbox thread for that number, marked via:"alfred".
  // BUG FIX — this used to read every SMS thread (capped at 1,000 rows) and
  // patch/insert by hand, which could miss the thread and start a second
  // one. find_or_create_inbox_thread does find-or-create-and-append in one
  // atomic call, same as the webhook's own logging.
  try {
    const msg = { id: crypto.randomUUID(), dir: "out", body, ts: Date.now(), via: "alfred" };
    await fetch(`${SUPABASE_URL}/rest/v1/rpc/find_or_create_inbox_thread`, {
      method: "POST", headers: { ...ctx.authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ p_owner_id: ctx.ownerId, p_channel: "sms", p_contact_phone: toPhone, p_contact_name: toPhone, p_customer_id: null, p_message: msg, p_unread: false }),
    });
  } catch { /* non-fatal */ }
  return true;
};

// Customer's own visits that haven't happened yet, soonest first.
const JOB_FIELDS = "id,title,scheduledDate,scheduledTime,status,arrivedAt,serviceCategory,isTrashCan,isRecurring,recurringMode,recurringFreq,recurringInterval,recurringWeekdays,tags,commLog";
const upcomingVisits = async (ctx: Ctx, customer: any): Promise<any[]> => {
  const today = businessToday(ctx.timeZone);
  const jobs = await sbGet(ctx, `jobs?customerId=eq.${encodeURIComponent(customer.id)}&select=${JOB_FIELDS}${ownerScope(ctx)}&status=neq.cancelled&status=neq.completed&scheduledDate=gte.${today}&order=scheduledDate.asc&limit=20`);
  return jobs;
};
// The visit the customer means: the one on visitDate if they named one,
// else the next one.
const pickVisit = (visits: any[], visitDate?: string) => {
  if (visitDate) return visits.find(v => v.scheduledDate === visitDate) || null;
  return visits[0] || null;
};

const unpaidInvoices = async (ctx: Ctx, customer: any) => {
  const rows = await sbGet(ctx, `estimates?customerId=eq.${encodeURIComponent(customer.id)}&invoiced=eq.true&select=id,total,paidAt,paidFull,paidDeposit,paymentLog,invoicedAt,createdAt${ownerScope(ctx)}&limit=50`);
  return rows.map((e: any) => {
    const total = Number(e.total) || 0;
    const paidDeposit = Number(e.paidDeposit) || 0;
    const discount = (Array.isArray(e.paymentLog) ? e.paymentLog : []).reduce((s: number, x: any) => s + (x?.type === "paid" ? Number(x?.discount) || 0 : 0), 0);
    const remaining = paidDeposit > 0 && !Number(e.paidFull) ? Math.max(0, total - discount - paidDeposit) : 0;
    const due = e.paidAt ? remaining : total;
    return { id: e.id, due: Math.round(due * 100) / 100, date: (e.invoicedAt || e.createdAt || "").slice(0, 10) };
  }).filter(e => e.due > 0).sort((a, b) => b.date.localeCompare(a.date));
};

const payLink = (ctx: Ctx, invoiceId: string) => `${ctx.origin || "https://smocks-crm.pages.dev"}/#/estimate/${invoiceId}`;

// Saves a request for the owner and texts them. The customer is only told
// "passed to Will" when the request really reached him (saved, or texted).
const askOwner = async (ctx: Ctx, customer: any, kind: string, jobId: string | null, proposed: Record<string, unknown>, ownerText: string): Promise<{ ok: boolean; error?: string }> => {
  const row = {
    id: crypto.randomUUID(), owner_id: ctx.ownerId, customer_id: customer.id, job_id: jobId, kind,
    proposed, customer_phone: customer.phone, status: "pending", created_at: new Date().toISOString(),
  };
  const saved = await sbWrite(ctx, "POST", "alfred_pending_actions", row);
  if (!saved.ok) console.error("[AlfredCustomerAgent] couldn't save pending request:", saved.error);
  const texted = await sendSms(ctx, ctx.ownerPhone, ownerText + (saved.ok ? ` Reply "yes" or "no" to Alfred, or open Alfred in the app.` : ` (Couldn't save this in the app — please answer them yourself.)`));
  if (!saved.ok && !texted) return { ok: false, error: "Couldn't reach the owner." };
  return { ok: true };
};

const OFF_REPLY = { notAllowed: true, instruction: "The owner hasn't allowed you to handle this. Call hand_off_to_owner, then tell the customer Will will get back to them." };

const buildTools = (perms: AlfredCustomerPerms) => {
  const tools: any[] = [];
  if (perms.schedule) tools.push({
    name: "get_my_appointment_status",
    description: "Look up THIS customer's own upcoming visits (trash can cleanings, pickups, cleaning jobs) — date, time, status, whether the crew has arrived. Use for 'are you coming today', 'when's my next cleaning', 'when is my pickup'.",
    input_schema: { type: "object", properties: {} },
  });
  if (perms.pricing) tools.push({
    name: "get_service_pricing",
    description: "Look up the price of a service by name (e.g. 'trash can cleaning', 'house wash', 'driveway') from the business's price list. Use for pricing questions. Never quote a price this tool didn't give you.",
    input_schema: { type: "object", properties: { serviceName: { type: "string" } }, required: ["serviceName"] },
  });
  if (perms.reschedule !== "off") tools.push({
    name: "propose_reschedule",
    description: perms.reschedule === "auto"
      ? "Customer wants to move a visit to another day. Moves it for real. Only call with a specific new date (YYYY-MM-DD) the customer asked for."
      : "Customer wants to move a visit to another day. Does NOT move anything — texts the owner the request for a yes/no. Only call with a specific new date (YYYY-MM-DD) the customer asked for.",
    input_schema: {
      type: "object",
      properties: {
        requestedDate: { type: "string", description: "New date, YYYY-MM-DD" },
        requestedTime: { type: "string", description: "HH:MM, optional" },
        visitDate: { type: "string", description: "Which visit to move (its current date, YYYY-MM-DD). Leave out for their next visit." },
      },
      required: ["requestedDate"],
    },
  });
  if (perms.skip !== "off") tools.push({
    name: "skip_visit",
    description: perms.skip === "auto"
      ? "Customer wants to skip or cancel a visit. Skips it for real: a repeating stop moves to its next date, a one-time job is cancelled."
      : "Customer wants to skip or cancel a visit. Does NOT change anything — texts the owner the request for a yes/no.",
    input_schema: {
      type: "object",
      properties: {
        visitDate: { type: "string", description: "Which visit (its date, YYYY-MM-DD). Leave out for their next visit." },
        reason: { type: "string", description: "Short reason in the customer's words, optional" },
      },
    },
  });
  if (perms.invoices !== "off") tools.push({
    name: "send_my_invoice",
    description: perms.invoices === "auto"
      ? "Customer asks what they owe, for their bill, or how to pay. Returns their unpaid balance and a pay link to include in your reply."
      : "Customer asks what they owe, for their bill, or how to pay. Texts the owner to approve sending the pay link.",
    input_schema: { type: "object", properties: {} },
  });
  tools.push({
    name: "hand_off_to_owner",
    description: "Pass the conversation to the owner (Will) — texts him what the customer wants. Use for anything you can't answer or aren't allowed to do: complaints, custom quotes, damage, refunds, discounts, a price you don't have, anything unclear.",
    input_schema: { type: "object", properties: { summary: { type: "string", description: "One line: what the customer wants" } }, required: ["summary"] },
  });
  return tools;
};

const executeTool = async (ctx: Ctx, customer: any, name: string, input: Record<string, any>, incomingText: string): Promise<any> => {
  const perms = permsOf(ctx);
  const today = businessToday(ctx.timeZone);
  const who = custName(customer);
  try {
    switch (name) {
      case "get_my_appointment_status": {
        if (!perms.schedule) return OFF_REPLY;
        const visits = await upcomingVisits(ctx, customer);
        if (visits.length === 0) return { success: true, summary: "No upcoming visit on file. Don't guess a date — offer to have Will follow up." };
        return {
          success: true,
          visits: visits.slice(0, 3).map(v => ({ what: visitLabel(v), date: v.scheduledDate, weekday: weekdayName(v.scheduledDate), time: v.scheduledTime || null, status: v.status, crewArrived: !!v.arrivedAt, isToday: v.scheduledDate === today, repeats: !!v.isRecurring })),
        };
      }
      case "get_service_pricing": {
        if (!perms.pricing) return OFF_REPLY;
        const rows = await sbGet(ctx, `services?select=name,price,description${ownerScope(ctx)}&limit=200`);
        const q = String(input.serviceName || "").toLowerCase().trim();
        if (!q) return { error: "serviceName required" };
        const match = rows.find((s: any) => (s.name || "").toLowerCase().includes(q)) || rows.find((s: any) => s.name && q.includes((s.name || "").toLowerCase()));
        // A service with no price (or $0) is not a price — never let the
        // model read "0" or null as one.
        if (!match || !(Number(match.price) > 0)) return { error: "No price on file for that — don't guess a price. Call hand_off_to_owner so Will can send a quote, and tell the customer he will." };
        return { success: true, service: match.name, startingPrice: Number(match.price), description: match.description || "" };
      }
      case "propose_reschedule": {
        if (perms.reschedule === "off") return OFF_REPLY;
        const to = String(input.requestedDate || "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(to)) return { error: "Need the new date as YYYY-MM-DD — ask the customer which day." };
        if (to < today) return { error: "That date is in the past — ask the customer for a future day." };
        const visits = await upcomingVisits(ctx, customer);
        const job = pickVisit(visits, input.visitDate);
        if (!job) return { error: input.visitDate ? `No visit on ${input.visitDate} — check get_my_appointment_status.` : "No upcoming visit on file to move. Call hand_off_to_owner." };
        const fromTxt = `${job.scheduledDate}${job.scheduledTime ? " " + job.scheduledTime : ""}`;
        const toTxt = `${to}${input.requestedTime ? " " + input.requestedTime : ""}`;
        if (perms.reschedule === "auto") {
          const patch: Record<string, unknown> = { scheduledDate: to };
          if (input.requestedTime) patch.scheduledTime = input.requestedTime;
          // A one-day weekly repeat (a "Wednesday" trash stop) follows the
          // visit's new weekday, same rule as the app (utils repeatDayPatch).
          if (job.recurringMode === "weekdays" && Array.isArray(job.recurringWeekdays) && job.recurringWeekdays.length === 1) {
            const wd = new Date(to + "T12:00:00Z").getUTCDay();
            if (job.recurringWeekdays[0] !== wd) patch.recurringWeekdays = [wd];
          }
          const w = await sbWrite(ctx, "PATCH", `jobs?id=eq.${encodeURIComponent(job.id)}${ownerScope(ctx)}`, patch);
          if (!w.ok) {
            console.error("[AlfredCustomerAgent] reschedule failed:", w.error);
            await sendSms(ctx, ctx.ownerPhone, `⚠️ ${who} asked to move their ${fromTxt} ${visitLabel(job)} to ${toTxt}, but I couldn't save the change. Please handle it.`);
            return { error: "Couldn't move it. Tell the customer you've passed it to Will and he'll confirm." };
          }
          await sendSms(ctx, ctx.ownerPhone, `✅ FYI — ${who} asked to move their ${fromTxt} ${visitLabel(job)}, so I moved it to ${toTxt} (Settings → Alfred for customers lets me do that without asking).`);
          return { success: true, done: true, newDate: to, weekday: weekdayName(to), newTime: input.requestedTime || null, instruction: "It's moved. Confirm the new day plainly to the customer." };
        }
        const sameDay = await sbGet(ctx, `jobs?scheduledDate=eq.${encodeURIComponent(to)}&select=id${ownerScope(ctx)}&status=neq.cancelled&limit=200`);
        const busy = sameDay.length >= 6 ? ` Heads up — ${sameDay.length} jobs already on that day.` : " That day looks open.";
        const r = await askOwner(ctx, customer, "reschedule", job.id,
          { fromDate: job.scheduledDate, fromTime: job.scheduledTime || "", toDate: to, toTime: input.requestedTime || "" },
          `📅 RESCHEDULE REQUEST: ${who} wants to move their ${fromTxt} ${visitLabel(job)} to ${toTxt}.${busy}`);
        if (!r.ok) return { error: "Couldn't reach Will. Tell the customer he'll get back to them." };
        return { success: true, waitingOnOwner: true, instruction: "Tell the customer you've asked Will and will confirm shortly. Do NOT say it's moved." };
      }
      case "skip_visit": {
        if (perms.skip === "off") return OFF_REPLY;
        const visits = await upcomingVisits(ctx, customer);
        const job = pickVisit(visits, input.visitDate);
        if (!job) return { error: input.visitDate ? `No visit on ${input.visitDate} — check get_my_appointment_status.` : "No upcoming visit on file to skip. Call hand_off_to_owner." };
        const reason = String(input.reason || "customer asked by text").slice(0, 120);
        if (perms.skip === "auto") {
          // The customer's other visits: a leftover visit next to an already booked
          // next one is cancelled, not moved onto it (trash audit 2026-12-05).
          const plan = skipVisitPlan(job, reason, today, visits);
          const w = await sbWrite(ctx, "PATCH", `jobs?id=eq.${encodeURIComponent(job.id)}${ownerScope(ctx)}`, plan.patch);
          if (!w.ok) {
            console.error("[AlfredCustomerAgent] skip failed:", w.error);
            await sendSms(ctx, ctx.ownerPhone, `⚠️ ${who} asked to skip their ${job.scheduledDate} ${visitLabel(job)}, but I couldn't save it. Please handle it.`);
            return { error: "Couldn't skip it. Tell the customer you've passed it to Will." };
          }
          await sendSms(ctx, ctx.ownerPhone, `✅ FYI — ${who} asked to skip their ${job.scheduledDate} ${visitLabel(job)}, so I ${plan.nextDate ? `skipped it (next visit ${plan.nextDate})` : "cancelled it"}.`);
          return { success: true, done: true, skippedDate: job.scheduledDate, nextVisit: plan.nextDate, instruction: plan.nextDate ? "Tell the customer that visit is skipped and when the next one is." : "Tell the customer that visit is cancelled." };
        }
        const r = await askOwner(ctx, customer, "skip", job.id, { date: job.scheduledDate, reason },
          `🚫 SKIP REQUEST: ${who} wants to skip their ${job.scheduledDate} ${visitLabel(job)}${input.reason ? ` ("${reason}")` : ""}.`);
        if (!r.ok) return { error: "Couldn't reach Will. Tell the customer he'll get back to them." };
        return { success: true, waitingOnOwner: true, instruction: "Tell the customer you've let Will know and will confirm shortly. Do NOT say it's skipped." };
      }
      case "send_my_invoice": {
        if (perms.invoices === "off") return OFF_REPLY;
        const open = await unpaidInvoices(ctx, customer);
        if (open.length === 0) return { success: true, nothingDue: true, instruction: "They have no unpaid invoice on file. Tell them so; if they think that's wrong, hand off to Will." };
        const inv = open[0];
        const total = open.reduce((s, e) => s + e.due, 0);
        if (perms.invoices === "auto") {
          await sendSms(ctx, ctx.ownerPhone, `💵 FYI — ${who} asked about their bill, so I sent them the pay link for $${inv.due.toFixed(2)}.`);
          return { success: true, amountDue: inv.due, otherUnpaid: open.length - 1, totalUnpaid: Math.round(total * 100) / 100, payLink: payLink(ctx, inv.id), instruction: "Give the customer the amount and the pay link exactly as given." };
        }
        const r = await askOwner(ctx, customer, "send_invoice", null, { invoiceId: inv.id, amount: inv.due },
          `💵 INVOICE REQUEST: ${who} asked about their bill ($${inv.due.toFixed(2)} unpaid). OK to text them the pay link?`);
        if (!r.ok) return { error: "Couldn't reach Will. Tell the customer he'll get back to them." };
        return { success: true, waitingOnOwner: true, instruction: "Tell the customer Will will send their invoice shortly. Don't state the amount." };
      }
      case "hand_off_to_owner": {
        const summary = String(input.summary || "").slice(0, 200) || "needs you";
        const ok = await sendSms(ctx, ctx.ownerPhone, `🙋 ${who} (${customer.phone || "no phone"}) — ${summary}. They said: "${incomingText.slice(0, 200)}". Reply to them from the Inbox.`);
        return { success: true, ownerNotified: ok, instruction: "Tell the customer Will will get back to them personally. Don't promise a time." };
      }
      default:
        return { error: `Unknown tool "${name}".` };
    }
  } catch (e: any) {
    return { error: e?.message || "Tool failed." };
  }
};

const callModel = async (modelKey: string, apiKey: string, systemPrompt: string, messages: Array<{ role: string; content: any }>, tools: any[]): Promise<{ text: string; toolUses: Array<{ id: string; name: string; input: any }>; stopReason: string; raw: unknown }> => {
  const def = effectiveModel(modelKey, SMS_MODELS[modelKey]);
  if (def.provider === "anthropic") {
    const res = await fetch(def.endpoint, { method: "POST", headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: def.modelId, max_tokens: def.maxTokens, system: systemPrompt, messages, tools }) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json() as any;
    const text = data.content?.find((b: any) => b.type === "text")?.text ?? "";
    const toolUses = (data.content ?? []).filter((b: any) => b.type === "tool_use").map((b: any) => ({ id: b.id, name: b.name, input: b.input ?? {} }));
    return { text, toolUses, stopReason: data.stop_reason ?? "end_turn", raw: data.content };
  }
  if (def.provider === "google") {
    const contents = messages.map((m: any) => {
      if (typeof m.content === "string") return { role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] };
      if (Array.isArray(m.content) && m.content[0]?.type === "tool_result") return { role: "user", parts: m.content.map((tr: any) => ({ functionResponse: { name: tr.tool_use_id, response: (() => { try { return JSON.parse(tr.content); } catch { return { result: tr.content }; } })() } })) };
      return { role: "model", parts: m.content };
    });
    const geminiTools = tools.length ? [{ functionDeclarations: tools.map((t: any) => ({ name: t.name, description: t.description, parameters: t.input_schema })) }] : undefined;
    const res = await fetch(`${def.endpoint}?key=${apiKey}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contents, ...(geminiTools ? { tools: geminiTools } : {}), generationConfig: { maxOutputTokens: def.maxTokens, thinkingConfig: { thinkingBudget: 0 } }, systemInstruction: { parts: [{ text: systemPrompt }] } }) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json() as any;
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const text = parts.filter((p: any) => typeof p.text === "string").map((p: any) => p.text).join("");
    const toolUses = parts.filter((p: any) => p.functionCall).map((p: any) => ({ id: p.functionCall.name, name: p.functionCall.name, input: p.functionCall.args ?? {} }));
    return { text, toolUses, stopReason: toolUses.length ? "tool_use" : "end_turn", raw: parts.length ? parts : [{ text }] };
  }
  // openai-compat
  const openAiMessages = [{ role: "system", content: systemPrompt }, ...messages.map((m: any) => {
    if (typeof m.content === "string") return { role: m.role, content: m.content };
    if (Array.isArray(m.content) && m.content[0]?.type === "tool_result") return m.content.map((tr: any) => ({ role: "tool", tool_call_id: tr.tool_use_id, content: tr.content }));
    return m.content;
  }).flat()];
  const openAiTools = tools.length ? tools.map((t: any) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } })) : undefined;
  const res = await fetch(def.endpoint, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ model: def.modelId, max_tokens: def.maxTokens, messages: openAiMessages, ...(openAiTools ? { tools: openAiTools } : {}) }) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json() as any;
  const choice = data.choices?.[0]?.message;
  const toolUses = (choice?.tool_calls ?? []).map((tc: any) => ({ id: tc.id, name: tc.function?.name, input: (() => { try { return JSON.parse(tc.function?.arguments || "{}"); } catch { return {}; } })() }));
  return { text: choice?.content ?? "", toolUses, stopReason: toolUses.length ? "tool_use" : "end_turn", raw: choice ?? { role: "assistant", content: "" } };
};

// The last few texts with this customer (last 24h), oldest first, as chat
// turns. BUG FIX — every text used to be answered with no memory at all, so
// "can you move my cleaning?" → "sure, what day?" → "Friday" lost the
// thread: the second message arrived alone and Alfred had no idea what
// "Friday" was about.
const recentTurns = async (ctx: Ctx, customer: any, incomingText: string): Promise<Array<{ role: string; content: string }>> => {
  try {
    const rows = await sbGet(ctx, `inbox_threads?customer_id=eq.${encodeURIComponent(customer.id)}&channel=eq.sms&select=messages${ownerScope(ctx)}&order=last_message_at.desc&limit=1`);
    const msgs: any[] = Array.isArray(rows[0]?.messages) ? rows[0].messages : [];
    const since = Date.now() - 24 * 60 * 60 * 1000;
    const recent = msgs.filter(m => m && typeof m.body === "string" && m.body.trim() && Number(m.ts) >= since)
      .sort((a, b) => Number(a.ts) - Number(b.ts));
    // The message being answered is already logged as the newest inbound one.
    const last = recent[recent.length - 1];
    if (last && last.dir === "in" && last.body.trim() === incomingText.trim()) recent.pop();
    const turns: Array<{ role: string; content: string }> = [];
    for (const m of recent.slice(-8)) {
      const role = m.dir === "in" ? "user" : "assistant";
      const text = String(m.body).slice(0, 500);
      if (turns.length && turns[turns.length - 1].role === role) turns[turns.length - 1].content += "\n" + text;
      else turns.push({ role, content: text });
    }
    while (turns.length && turns[0].role !== "user") turns.shift(); // must start with the customer
    if (turns.length && turns[turns.length - 1].role === "user") turns.pop(); // must end with Alfred before the new text
    return turns;
  } catch {
    return [];
  }
};

const MODE_LINE: Record<string, Record<string, string>> = {
  reschedule: {
    off: "- Moving a visit: NOT allowed. If they ask, call hand_off_to_owner.",
    ask: "- Moving a visit: use propose_reschedule (needs a specific new date). It only asks Will. Tell them you'll confirm shortly — never say it's moved.",
    auto: "- Moving a visit: use propose_reschedule (needs a specific new date). It moves it for real; then confirm the new day plainly.",
  },
  skip: {
    off: "- Skipping/cancelling a visit: NOT allowed. If they ask, call hand_off_to_owner.",
    ask: "- Skipping/cancelling a visit: use skip_visit. It only asks Will. Never say it's skipped.",
    auto: "- Skipping/cancelling a visit: use skip_visit. It skips it for real; then tell them when the next visit is.",
  },
  invoices: {
    off: "- Bills/invoices/payments: NOT allowed. If they ask, call hand_off_to_owner.",
    ask: "- Bills/invoices/payments: use send_my_invoice. It asks Will first; don't state an amount.",
    auto: "- Bills/invoices/payments: use send_my_invoice and give them the amount and pay link it returns.",
  },
};

// Returns null if this text should NOT be auto-handled (no model key set) —
// the caller then leaves the message in the Inbox for the owner, as before.
export const runAlfredCustomerAgent = async (
  ctx: Ctx,
  customer: any,
  modelKeys: Record<string, string>,
  modelPriority: string[] | undefined,
  incomingText: string,
): Promise<string | null> => {
  const chain = (modelPriority && modelPriority.length ? modelPriority : DEFAULT_PRIORITY).filter(m => SMS_MODELS[m] && !!modelKeys?.[m]);
  if (chain.length === 0) return null;
  const perms = permsOf(ctx);
  const tools = buildTools(perms);
  const today = businessToday(ctx.timeZone);

  const systemPrompt = `You are Alfred, texting on behalf of ${ctx.companyName} (trash can cleaning and pressure washing) with an EXISTING CUSTOMER, ${customer.firstName || "the customer"}. The owner is Will. Today is ${weekdayName(today)} ${today}. Keep replies short and friendly (1-2 sentences, plain text, no markdown). Be polite and normal — no gimmick personality.

What you may do (set by Will — follow exactly):
- Pricing questions: ${perms.pricing ? "use get_service_pricing. Only quote a price it returns." : "NOT allowed — call hand_off_to_owner."}
- Schedule questions: ${perms.schedule ? "use get_my_appointment_status." : "NOT allowed — call hand_off_to_owner."}
${MODE_LINE.reschedule[perms.reschedule]}
${MODE_LINE.skip[perms.skip]}
${MODE_LINE.invoices[perms.invoices]}

Rules that always apply:
- Never make up a price, date, time, discount or promise. If a tool didn't give it to you, you don't know it.
- When a customer names a day ("Friday", "next week"), turn it into a real date from today's date before calling a tool. If it's unclear which day, ask.
- If you're unsure, it's a complaint, damage, a refund, a custom quote, or anything not listed above: call hand_off_to_owner and tell them Will will get back to them.
- Never discuss any OTHER customer or internal business details (revenue, other appointments, staff).
- Never tell the customer something is done unless a tool said done:true.`;

  const history = await recentTurns(ctx, customer, incomingText);
  let finalText = "";
  let anyModelAnswered = false;
  for (const modelKey of chain) {
    const apiKey = modelKeys[modelKey];
    const convMessages: Array<{ role: string; content: any }> = [...history, { role: "user", content: incomingText }];
    let rounds = 0;
    let localFinal = "";
    let failed = false;
    let didAct = false;
    while (rounds < 4) {
      rounds++;
      try {
        const result = await callModel(modelKey, apiKey, systemPrompt, convMessages, tools);
        if (result.text) localFinal = result.text;
        if (result.toolUses.length > 0 && result.stopReason === "tool_use") {
          convMessages.push({ role: "assistant", content: result.raw });
          const results = await Promise.all(result.toolUses.map(async (tu) => ({
            type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(await executeTool(ctx, customer, tu.name, tu.input || {}, incomingText)),
          })));
          didAct = true;
          convMessages.push({ role: "user", content: results });
          continue;
        }
        break;
      } catch (e: any) {
        console.error(`[AlfredCustomerAgent] ${modelKey} failed:`, e?.message);
        failed = true;
        break;
      }
    }
    // A model that already ran a tool (texted Will, moved a visit) must not
    // be retried on the next model — that would do it twice.
    if (!failed || didAct) { finalText = localFinal; anyModelAnswered = !failed; break; }
  }
  if (finalText) return finalText;
  // Every model failed or came back empty: tell Will instead of leaving the
  // customer with a promise nobody sees.
  await sendSms(ctx, ctx.ownerPhone, `🙋 ${custName(customer)} texted: "${incomingText.slice(0, 200)}" — Alfred couldn't answer${anyModelAnswered ? "" : " (AI models not responding)"}. Please reply from the Inbox.`).catch(() => {});
  return "Thanks for reaching out — Will will get back to you shortly!";
};
