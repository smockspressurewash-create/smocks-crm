// Trash can "cleaning is today" texts. Owner request: "Make sure all the
// texts send out letting people know the trash can cleaning is today."
//
// Run by check-reminders.ts (pinged every 5 minutes by Supabase pg_cron,
// migration 0113, with the GitHub Scheduler workflow as a backup). Between 7am and 6pm in the owner's time zone, every trash can
// customer with a stop today gets one text. A stop counts as today when the
// job's date is today or one of its repeats lands today, the same way the
// Trash Cans page lays out its days (projected repeats included).
//
// Each text is claimed first with an owner_records row (kind
// "trash_day_text", id "<customerId>@<date>"), so two runs at the same time
// can't both send it. A failed send removes the claim so the next run tries
// again. Texts go out in batches sized to the run's request budget (claimed
// in one request before any is sent); whoever doesn't fit gets theirs on the
// next run. Customers who replied STOP, test clients and customers with no
// phone are skipped. Owners can turn it off in the Trash Cans page
// (app_settings trashDayOfText = false).
import { twilioAccountSid } from "./twilioAccount";
import { toE164 } from "./bulkTextSend";
import { logSmsToInbox } from "./inboxLog";
import { type SubrequestBudget, unlimitedBudget } from "./subrequestBudget";

const SUPABASE_URL = "https://boaqaihymgmrhnjtiqrs.supabase.co";
type Twilio = { sid: string; token: string; from: string };

export const DEFAULT_TRASH_DAY_MESSAGE = "Hi {first}! Just a reminder that your trash can cleaning with {company} is today. Please leave your cans out after pickup. Reply STOP to opt out.";

const RECURRING_FREQ_DAYS: Record<string, number> = { weekly: 7, biweekly: 14, monthly: 30, quarterly: 90, biannual: 182, annual: 365 };
const ymd = (d: Date) => d.toISOString().slice(0, 10);

// Same rules as src/lib/utils.ts computeNextRecurringDate (that file can't be
// imported here: it pulls in the browser Supabase client).
// A visit moved for one time only carries "usual-cycle:<original date>";
// its repeats keep counting from that date (see src/lib/utils.ts).
export const nextRepeatDate = (job: any, fromDateStr: string): string => {
  const t = (Array.isArray(job?.tags) ? job.tags : []).find((x: any) => typeof x === "string" && x.startsWith("usual-cycle:"));
  const anchor = t && /^\d{4}-\d{2}-\d{2}$/.test(t.slice(12)) ? t.slice(12) : "";
  if (!anchor || anchor >= fromDateStr) return nextRepeatDateRaw(job, fromDateStr);
  let d = anchor;
  for (let i = 0; i < 400 && d <= fromDateStr; i++) { const n = nextRepeatDateRaw(job, d); if (n <= d) return nextRepeatDateRaw(job, fromDateStr); d = n; }
  return d > fromDateStr ? d : nextRepeatDateRaw(job, fromDateStr);
};
const nextRepeatDateRaw = (job: any, fromDateStr: string): string => {
  const from = new Date(fromDateStr + "T12:00:00Z");
  const mode = job.recurringMode || "preset";
  const add = (days: number) => { const d = new Date(from); d.setUTCDate(d.getUTCDate() + days); return ymd(d); };
  const weekdays = Array.isArray(job.recurringWeekdays) ? job.recurringWeekdays : [];
  if (mode === "weekdays" && weekdays.length > 0) {
    const wanted = new Set(weekdays.map(Number));
    for (let i = 1; i <= 14; i++) {
      const d = new Date(from); d.setUTCDate(from.getUTCDate() + i);
      if (wanted.has(d.getUTCDay())) return ymd(d);
    }
    return fromDateStr;
  }
  const n = Math.max(1, Number(job.recurringInterval) || 1);
  if (mode === "days") return add(n);
  if (mode === "weeks") return add(n * 7);
  if (mode === "months") { const d = new Date(from); d.setUTCMonth(d.getUTCMonth() + n); return ymd(d); }
  return add(RECURRING_FREQ_DAYS[job.recurringFreq] || 30);
};

// True when this trash can job has a stop on `day` (YYYY-MM-DD).
export const trashStopOn = (job: any, day: string): boolean => {
  if (!job || job.status === "cancelled" || job.status === "completed" || !job.scheduledDate) return false;
  if (job.dayAssignmentConfirmed === false) return false;
  let d = String(job.scheduledDate).slice(0, 10);
  for (let i = 0; i < 400 && d <= day; i++) {
    if (d === day) return true;
    if (!job.isRecurring) return false;
    const next = nextRepeatDate(job, d);
    if (next <= d) return false;
    d = next;
  }
  return false;
};

const localParts = (tz: string) => {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(new Date())) p[x.type] = x.value;
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
};

// Day before (owner request: "later in the evening let people for tomorrow
// know it's tomorrow"): between 5pm and 9pm, every customer with a stop
// tomorrow gets one "your cleaning is tomorrow" text. Same rules as above;
// claim kind "trash_eve_text". Off switch: app_settings trashDayBeforeText.
export const DEFAULT_TRASH_EVE_MESSAGE = "Hi {first}! Just a reminder that your trash can cleaning with {company} is tomorrow ({weekday}). Please leave your cans out after pickup. Reply STOP to opt out.";

const addDays = (day: string, n: number) => { const d = new Date(day + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const weekdayName = (day: string) => new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });

type Pass = { kind: string; on: (s: any) => boolean; fromHour: number; toHour: number; daysAhead: number; template: (s: any) => string };
const PASSES: Pass[] = [
  { kind: "trash_day_text", on: s => s.trashDayOfText !== false, fromHour: 7, toHour: 18, daysAhead: 0, template: s => String(s.trashDayOfTextMessage || DEFAULT_TRASH_DAY_MESSAGE) },
  { kind: "trash_eve_text", on: s => s.trashDayBeforeText !== false, fromHour: 17, toHour: 21, daysAhead: 1, template: s => String(s.trashDayBeforeTextMessage || DEFAULT_TRASH_EVE_MESSAGE) },
];

// Request budget (BUG FIX 2026-12-05, see subrequestBudget.ts): each function
// below takes an optional SubrequestBudget from /api/check-reminders and
// stops before it runs out, reporting `more`/`left` so the next run picks up
// the rest. Without one they behave as before (no limit).

// Catch-up for repeating trash can stops (owner report: optimized days
// "unoptimized themselves", and today's stops were missing from the home
// page). A repeating stop's row keeps the date of its last booked visit until
// someone finishes it. If a visit was missed, or the next visit was booked on
// the wrong date (the month-end bug fixed 2026-12-02), the row sits in the
// past: the Trash Cans page still shows it as a projected repeat, but the home
// page, crew app and Google Calendar (which go by the row's own date) don't.
// Once a day this moves each such row to its next visit on or after today,
// keeping its time (the saved route order) and noting the move on the job.
export async function rollForwardTrashStops(
  authHeaders: Record<string, string>,
  budgetMs = 8000,
  budget: SubrequestBudget = unlimitedBudget(),
  maxMoves = Number.MAX_SAFE_INTEGER,
): Promise<{ moved: number; more: boolean }> {
  const deadline = Date.now() + budgetMs;
  const out = { moved: 0, more: false };
  if (!budget.has(1)) { out.more = true; return out; }
  // Only rows dated before tomorrow (UTC) can be in the past in a US time zone.
  const before = addDays(ymd(new Date()), 1);
  const res = await budget.fetch(`${SUPABASE_URL}/rest/v1/jobs?serviceCategory=eq.trash_can&status=eq.scheduled&isRecurring=is.true&scheduledDate=lt.${before}&select=*&order=scheduledDate.asc&limit=5000`, { headers: authHeaders }).catch(() => null);
  const rows: any[] = res?.ok ? await res.json().catch(() => []) : [];
  if (!Array.isArray(rows) || rows.length === 0) return out;
  const tzByOwner = new Map<string, string>();
  for (const j of rows) {
    if (!j?.owner_id || !j.scheduledDate || j.dayAssignmentConfirmed === false) continue;
    if (Date.now() > deadline || out.moved >= maxMoves) { out.more = true; break; }
    if (!tzByOwner.has(j.owner_id)) {
      if (!budget.has(2)) { out.more = true; break; }
      const sRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/app_settings?owner_id=eq.${encodeURIComponent(j.owner_id)}&select=data&limit=1`, { headers: authHeaders }).catch(() => null);
      const sRows = sRes?.ok ? await sRes.json().catch(() => []) : [];
      tzByOwner.set(j.owner_id, (Array.isArray(sRows) && sRows[0]?.data?.timeZone) || "America/New_York");
    }
    let today: string;
    try { today = localParts(tzByOwner.get(j.owner_id)!).day; } catch { today = localParts("America/New_York").day; }
    const from = String(j.scheduledDate).slice(0, 10);
    if (from >= today) continue;
    let d = from;
    for (let i = 0; i < 400 && d < today; i++) { const n = nextRepeatDate(j, d); if (n <= d) { d = ""; break; } d = n; }
    if (!d || d < today) continue;
    if (!budget.has(1)) { out.more = true; break; }
    const note = { id: crypto.randomUUID(), type: "note", date: today, note: `Repeat visit moved from ${from} to ${d} (the ${from} visit wasn't marked done)` };
    const patch = { scheduledDate: d, commLog: [...(Array.isArray(j.commLog) ? j.commLog : []), note] };
    // Only if nobody changed it meanwhile (same date, still scheduled).
    const up = await budget.fetch(`${SUPABASE_URL}/rest/v1/jobs?id=eq.${encodeURIComponent(j.id)}&scheduledDate=eq.${encodeURIComponent(from)}&status=eq.scheduled`, {
      method: "PATCH", headers: { ...authHeaders, "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(patch),
    }).catch(() => null);
    const changed = up?.ok ? await up.json().catch(() => []) : [];
    if (Array.isArray(changed) && changed.length > 0) out.moved++;
  }
  return out;
}

// OWNER REPORT (2026-12-02): stops finished from the home page showed "Off
// schedule" — the next quarterly visit never saved. For every repeating trash
// can stop finished in the last 3 days whose customer has no open trash can
// stop (and wasn't taken off the schedule or deleted), book its next visit (a copy of the finished row, next repeat date,
// visit-only fields cleared). Runs with the scheduler; one per customer.
export async function ensureNextTrashVisits(
  authHeaders: Record<string, string>,
  budgetMs = 8000,
  budget: SubrequestBudget = unlimitedBudget(),
  maxBooks = Number.MAX_SAFE_INTEGER,
): Promise<{ booked: number; more: boolean }> {
  const deadline = Date.now() + budgetMs;
  const out = { booked: 0, more: false };
  if (!budget.has(4)) { out.more = true; return out; }
  const since = new Date(Date.now() - 3 * 86400000).toISOString();
  const doneRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/jobs?serviceCategory=eq.trash_can&status=eq.completed&isRecurring=is.true&completedAt=gte.${encodeURIComponent(since)}&select=*&order=completedAt.desc&limit=2000`, { headers: authHeaders }).catch(() => null);
  const done: any[] = doneRes?.ok ? await doneRes.json().catch(() => []) : [];
  if (!Array.isArray(done) || done.length === 0) return out;
  const openRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/jobs?serviceCategory=eq.trash_can&status=in.(scheduled,in_progress)&select=customerId,owner_id&limit=10000`, { headers: authHeaders }).catch(() => null);
  const open: any[] = openRes?.ok ? await openRes.json().catch(() => []) : [];
  if (!Array.isArray(open)) return out;
  const hasOpen = new Set(open.map(o => `${o.owner_id}|${o.customerId}`));
  // Never re-book a customer taken off the schedule (a cancelled stop) or deleted.
  // Only customers that still need a booking are looked up (shorter URLs, fewer rows).
  const custIds = [...new Set(done.filter(j => j.customerId && !hasOpen.has(`${j.owner_id}|${j.customerId}`)).map(j => j.customerId))];
  if (custIds.length === 0) return out;
  const offRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/jobs?serviceCategory=eq.trash_can&status=eq.cancelled&customerId=in.(${custIds.map(encodeURIComponent).join(",")})&select=customerId,owner_id&limit=5000`, { headers: authHeaders }).catch(() => null);
  const off: any[] = offRes?.ok ? await offRes.json().catch(() => null) : null;
  const custRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/customers?id=in.(${custIds.map(encodeURIComponent).join(",")})&select=id,owner_id&limit=5000`, { headers: authHeaders }).catch(() => null);
  const custs: any[] = custRes?.ok ? await custRes.json().catch(() => null) : null;
  if (!Array.isArray(off) || !Array.isArray(custs)) return out; // can't check safely: do nothing
  const stopped = new Set(off.map(o => `${o.owner_id}|${o.customerId}`));
  const exists = new Set(custs.map(c => `${c.owner_id}|${c.id}`));
  const seen = new Set<string>();
  outer: for (const j of done) {
    const key = `${j.owner_id}|${j.customerId}`;
    if (!j.customerId || !j.owner_id || hasOpen.has(key) || seen.has(key) || stopped.has(key) || !exists.has(key)) continue;
    if (Date.now() > deadline || out.booked >= maxBooks || !budget.has(1)) { out.more = true; break; }
    seen.add(key); // only the latest finished visit per customer
    const nextDate = nextRepeatDate(j, String(j.scheduledDate || j.completedAt || "").slice(0, 10));
    if (!nextDate || nextDate <= String(j.scheduledDate || "").slice(0, 10)) continue;
    const row: any = { ...j };
    for (const f of ["organizationId", "org_id", "inconvenienceFeeCharged", "inconvenienceFeeChargedAt", "inconvenienceFeePendingConfirmation", "created_at", "updated_at"]) delete row[f];
    const reset = (list: any) => Array.isArray(list) ? list.map((c: any) => ({ ...c, done: false })) : list;
    Object.assign(row, {
      id: crypto.randomUUID(), status: "scheduled", scheduledDate: nextDate, completedAt: null, arrivedAt: null, clockInAt: null,
      loggedHours: 0, googleEventId: null, signOff: null, photos: [], videos: [], paymentStatus: null, paymentType: null, amountCollected: null,
      invoiceSentAt: null, pipelineStage: null, lunchStartAt: null, lunchMinutes: null, lunchExceeded: null,
      checklist: reset(j.checklist), preChecklist: reset(j.preChecklist), duringChecklist: reset(j.duringChecklist), postChecklist: reset(j.postChecklist),
      commLog: [{ id: crypto.randomUUID(), type: "note", date: nextDate, note: `Next visit booked automatically after the ${String(j.scheduledDate).slice(0, 10)} visit` }],
      createdAt: new Date().toISOString(),
    });
    if ("crewGoogleEventIds" in row) row.crewGoogleEventIds = {};
    let body = row;
    for (let i = 0; i < 8; i++) {
      // Out of requests mid-retry: nothing was saved, so the next run books it.
      if (!budget.has(1)) { out.more = true; break outer; }
      const ins = await budget.fetch(`${SUPABASE_URL}/rest/v1/jobs`, { method: "POST", headers: { ...authHeaders, "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify(body) }).catch(() => null);
      if (ins?.ok) { out.booked++; hasOpen.add(key); break; }
      const msg = ins ? await ins.text().catch(() => "") : "";
      const m = msg.match(/Could not find the '([^']+)' column/);
      if (!m || !(m[1] in body)) { console.warn("[ensureNextTrashVisits] insert failed:", ins?.status, msg.slice(0, 160)); break; }
      const { [m[1]]: _gone, ...rest } = body; body = rest;
    }
  }
  return out;
}

// Requests each text costs: the Twilio send. The Inbox copies of a whole
// batch go in one request (log_sms_batch_to_inbox, migration 0113); until
// that function exists each copy is its own request, so a text costs 2.
// null = not checked yet in this worker (one empty call finds out).
let inboxBatchMissing: boolean | null = null;
const perText = () => (inboxBatchMissing === false ? 1 : 2);
const isMissingFn = (status: number, detail: string) => status === 404 || /PGRST202|Could not find the function/i.test(detail);
async function probeInboxBatch(budget: SubrequestBudget, authHeaders: Record<string, string>): Promise<void> {
  const res = await budget.fetch(`${SUPABASE_URL}/rest/v1/rpc/log_sms_batch_to_inbox`, {
    method: "POST", headers: { ...authHeaders, "Content-Type": "application/json" }, body: JSON.stringify({ p_owner_id: null, p_items: [] }),
  }).catch(() => null);
  if (!res) return; // unknown still: stay on the safe 2-per-text sizing
  if (res.ok) { inboxBatchMissing = false; return; }
  const detail = await res.text().catch(() => "");
  if (isMissingFn(res.status, detail)) inboxBatchMissing = true;
}
// Kept back so a pass can always save what it sent, give back what it didn't
// and copy the batch to the Inbox.
const PASS_RESERVE = 3;

async function logBatchToInbox(budget: SubrequestBudget, authHeaders: Record<string, string>, serviceRoleKey: string, ownerId: string, items: { phone: string; name: string; customerId: string; body: string }[]): Promise<void> {
  if (items.length === 0) return;
  const res = await budget.fetch(`${SUPABASE_URL}/rest/v1/rpc/log_sms_batch_to_inbox`, {
    method: "POST", headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ p_owner_id: ownerId, p_items: items.map(i => ({ ...i, message: { id: crypto.randomUUID(), dir: "out", body: i.body, ts: Date.now(), status: "sent" } })) }),
  }).catch(() => null);
  if (res?.ok) return;
  const detail = res ? await res.text().catch(() => "") : "network";
  if (res && isMissingFn(res.status, detail)) {
    // Migration 0113 not run yet: copy one by one with what's left (the texts went out either way).
    inboxBatchMissing = true;
    let skipped = 0;
    for (const i of items) {
      if (!budget.has(1)) { skipped++; continue; }
      await logSmsToInbox(serviceRoleKey, { ownerId, phone: i.phone, name: i.name, customerId: i.customerId, body: i.body }, budget.fetch).catch(() => {});
    }
    if (skipped) console.warn(`[trashDayTexts] ${skipped} sent text(s) not copied to the Inbox (out of requests); run migration 0113`);
    return;
  }
  console.warn("[trashDayTexts] Inbox copy failed:", res?.status ?? "network", detail.slice(0, 160));
}

export async function runTrashDayTexts(
  authHeaders: Record<string, string>,
  serviceRoleKey: string,
  getTwilio: (ownerId: string) => Promise<Twilio | null>,
  budgetMs = 20000,
  budget: SubrequestBudget = unlimitedBudget(),
): Promise<{ sent: number; failed: number; owners: number; left: number; errors: string[] }> {
  const deadline = Date.now() + budgetMs;
  // `left` = customers due a text that this run didn't get to (out of time or
  // requests); the next run sends them.
  const out = { sent: 0, failed: 0, owners: 0, left: 0, errors: [] as string[] };
  if (!budget.has(1)) return out;
  const jobsRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/jobs?serviceCategory=eq.trash_can&status=in.(scheduled,in_progress)&select=*&limit=5000`, { headers: authHeaders }).catch(() => null);
  const jobs: any[] = jobsRes?.ok ? await jobsRes.json().catch(() => []) : [];
  if (!Array.isArray(jobs) || jobs.length === 0) return out;
  const byOwner = new Map<string, any[]>();
  for (const j of jobs) { if (j?.owner_id) (byOwner.get(j.owner_id) || byOwner.set(j.owner_id, []).get(j.owner_id)!).push(j); }

  for (const [ownerId, ownerJobs] of byOwner) {
    if (Date.now() > deadline || !budget.has(1)) break;
    const sRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/app_settings?owner_id=eq.${encodeURIComponent(ownerId)}&select=data&limit=1`, { headers: authHeaders }).catch(() => null);
    const sRows = sRes?.ok ? await sRes.json().catch(() => []) : [];
    const settings = (Array.isArray(sRows) && sRows[0]?.data) || {};
    let now: { day: string; hour: number };
    try { now = localParts(settings.timeZone || "America/New_York"); } catch { now = localParts("America/New_York"); }
    const holidays: string[] = Array.isArray(settings.trashCanHolidayDates) ? settings.trashCanHolidayDates : [];
    const company = settings.companyName || "us";
    let countedOwner = false;
    let twilio: Twilio | null | undefined;
    for (const pass of PASSES) {
      if (!pass.on(settings) || now.hour < pass.fromHour || now.hour >= pass.toHour) continue;
      const target = addDays(now.day, pass.daysAhead);
      // A date the owner listed as a holiday has no cleanings.
      if (holidays.includes(target)) continue;
      const stops = ownerJobs.filter(j => trashStopOn(j, target));
      if (stops.length === 0) continue;
      const custIds = [...new Set(stops.map(j => j.customerId).filter(Boolean))];
      if (!countedOwner) { out.owners++; countedOwner = true; }
      // Twilio login (1-2 requests) + customers + already-claimed + claim, then at least one text.
      if (Date.now() > deadline || !budget.has((twilio === undefined ? 2 : 0) + (inboxBatchMissing === null ? 1 : 0) + 4 + PASS_RESERVE + perText())) { out.left += custIds.length; continue; }
      if (twilio === undefined) twilio = await getTwilio(ownerId).catch(() => null);
      if (!twilio) { out.errors.push(`owner ${ownerId}: Twilio not set up`); break; }
      const cRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/customers?owner_id=eq.${encodeURIComponent(ownerId)}&id=in.(${custIds.map(encodeURIComponent).join(",")})&select=id,firstName,lastName,phone,smsOptOut,isTestClient`, { headers: authHeaders }).catch(() => null);
      const custs: any[] = cRes?.ok ? await cRes.json().catch(() => []) : [];
      if (!Array.isArray(custs)) continue;
      const eligible = custs.filter(c => c?.id && c.phone && !c.smsOptOut && !c.isTestClient);
      if (eligible.length === 0) continue;
      // Who already has this text (sent, being sent, or refused for good). One
      // read, so a run never wastes its requests on customers already done.
      const doneRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/owner_records?owner_id=eq.${encodeURIComponent(ownerId)}&kind=eq.${pass.kind}&id=like.${encodeURIComponent(`*@${target}`)}&select=id&limit=10000`, { headers: authHeaders }).catch(() => null);
      const doneRows: any[] = doneRes?.ok ? await doneRes.json().catch(() => null) : null;
      if (!Array.isArray(doneRows)) { out.errors.push(`owner ${ownerId}: couldn't read which ${pass.kind} texts already went out`); out.left += eligible.length; continue; }
      const already = new Set(doneRows.map(r => String(r.id)));
      const todo = eligible.filter(c => !already.has(`${c.id}@${target}`));
      if (todo.length === 0) continue;
      const accountSid = await twilioAccountSid(twilio.sid, twilio.token, budget.fetch);
      if (inboxBatchMissing === null) await probeInboxBatch(budget, authHeaders);
      // As many as this run's requests allow (1 for the claim, then perText() each, PASS_RESERVE kept back).
      const room = Math.max(0, Math.floor((budget.left() - 1 - PASS_RESERVE) / perText()));
      const batch = todo.slice(0, room);
      out.left += todo.length - batch.length;
      if (batch.length === 0) continue;
      // Claim the whole batch in one request BEFORE sending. ignore-duplicates
      // returns only the rows this run inserted, so a customer claimed by an
      // overlapping run (or texted already) is never texted again.
      const claimRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/owner_records?on_conflict=owner_id,kind,id`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=representation" },
        body: JSON.stringify(batch.map(c => ({ owner_id: ownerId, kind: pass.kind, id: `${c.id}@${target}`, data: { customerId: c.id, date: target, status: "sending" } }))),
      }).catch(() => null);
      const claimedRows: any[] = claimRes?.ok ? await claimRes.json().catch(() => []) : [];
      const mine = new Set((Array.isArray(claimedRows) ? claimedRows : []).map(r => String(r.id)));
      if (mine.size === 0) continue;
      const template = pass.template(settings);
      const auth = `Basic ${btoa(`${twilio.sid}:${twilio.token}`)}`;
      const finished: any[] = []; // sent, or refused for good: keep the claim
      const release: string[] = []; // failed or not reached: next run tries again
      const inbox: { phone: string; name: string; customerId: string; body: string }[] = [];
      for (const c of batch) {
        const claimId = `${c.id}@${target}`;
        if (!mine.has(claimId)) continue; // another run has it
        if (Date.now() > deadline || !budget.has(perText() + PASS_RESERVE)) { release.push(claimId); out.left++; continue; }
        const body = template.replace(/\{first\}/g, c.firstName || "there").replace(/\{company\}/g, company).replace(/\{weekday\}/g, weekdayName(target));
        const params = new URLSearchParams({ To: toE164(c.phone) || c.phone, From: twilio.from, Body: body });
        const smsRes = await budget.fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
          method: "POST", headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" }, body: params.toString(),
        }).catch(() => null);
        if (smsRes?.ok) {
          out.sent++;
          finished.push({ owner_id: ownerId, kind: pass.kind, id: claimId, data: { customerId: c.id, date: target, status: "sent", sentAt: new Date().toISOString() } });
          const copy = { phone: c.phone, name: `${c.firstName || ""} ${c.lastName || ""}`.trim(), customerId: c.id, body };
          if (inboxBatchMissing !== false) await logSmsToInbox(serviceRoleKey, { ownerId, ...copy }, budget.fetch).catch(() => {});
          else inbox.push(copy);
        } else {
          out.failed++;
          const detail = smsRes ? await smsRes.text().catch(() => "") : "network";
          out.errors.push(`${c.id}: Twilio ${smsRes?.status ?? "network"} ${detail.slice(0, 120)}`);
          // Twilio refused this number for good (21211 invalid, 21610 replied STOP): keep the claim so it isn't retried every run.
          if (/"code":\s*(21211|21610|21614)/.test(detail)) finished.push({ owner_id: ownerId, kind: pass.kind, id: claimId, data: { customerId: c.id, date: target, status: "failed", error: detail.slice(0, 120) } });
          else release.push(claimId);
        }
      }
      // Up to three requests for the whole batch (kept back above). A text already
      // claimed stays claimed even if marking it "sent" fails, so it's never
      // sent twice.
      if (finished.length) await budget.fetch(`${SUPABASE_URL}/rest/v1/owner_records?on_conflict=owner_id,kind,id`, { method: "POST", headers: { ...authHeaders, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(finished) }).catch(() => {});
      if (release.length) await budget.fetch(`${SUPABASE_URL}/rest/v1/owner_records?owner_id=eq.${encodeURIComponent(ownerId)}&kind=eq.${pass.kind}&id=in.(${release.map(encodeURIComponent).join(",")})`, { method: "DELETE", headers: authHeaders }).catch(() => {});
      // Inbox copies last: if they fall back to one request each, they can't
      // eat the requests needed to save claims above.
      await logBatchToInbox(budget, authHeaders, serviceRoleKey, ownerId, inbox);
    }
  }
  return out;
}
