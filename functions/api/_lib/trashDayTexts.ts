// Trash can "cleaning is today" texts. Owner request: "Make sure all the
// texts send out letting people know the trash can cleaning is today."
//
// Run by check-reminders.ts (pinged every 10 minutes by the Scheduler
// workflow). Between 7am and 6pm in the owner's time zone, every trash can
// customer with a stop today gets one text. A stop counts as today when the
// job's date is today or one of its repeats lands today, the same way the
// Trash Cans page lays out its days (projected repeats included).
//
// Each text is claimed first with an owner_records row (kind
// "trash_day_text", id "<customerId>@<date>"), so two runs at the same time
// can't both send it. A failed send removes the claim so the next run tries
// again. Customers who replied STOP, test clients and customers with no
// phone are skipped. Owners can turn it off in the Trash Cans page
// (app_settings trashDayOfText = false).
import { twilioAccountSid } from "./twilioAccount";
import { toE164 } from "./bulkTextSend";
import { logSmsToInbox } from "./inboxLog";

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

// Catch-up for repeating trash can stops (owner report: optimized days
// "unoptimized themselves", and today's stops were missing from the home
// page). A repeating stop's row keeps the date of its last booked visit until
// someone finishes it. If a visit was missed, or the next visit was booked on
// the wrong date (the month-end bug fixed 2026-12-02), the row sits in the
// past: the Trash Cans page still shows it as a projected repeat, but the home
// page, crew app and Google Calendar (which go by the row's own date) don't.
// Once a day this moves each such row to its next visit on or after today,
// keeping its time (the saved route order) and noting the move on the job.
export async function rollForwardTrashStops(authHeaders: Record<string, string>, budgetMs = 8000): Promise<{ moved: number }> {
  const deadline = Date.now() + budgetMs;
  const out = { moved: 0 };
  const res = await fetch(`${SUPABASE_URL}/rest/v1/jobs?serviceCategory=eq.trash_can&status=eq.scheduled&isRecurring=is.true&select=*&limit=5000`, { headers: authHeaders }).catch(() => null);
  const rows: any[] = res?.ok ? await res.json().catch(() => []) : [];
  if (!Array.isArray(rows) || rows.length === 0) return out;
  const tzByOwner = new Map<string, string>();
  for (const j of rows) {
    if (Date.now() > deadline) break;
    if (!j?.owner_id || !j.scheduledDate || j.dayAssignmentConfirmed === false) continue;
    if (!tzByOwner.has(j.owner_id)) {
      const sRes = await fetch(`${SUPABASE_URL}/rest/v1/app_settings?owner_id=eq.${encodeURIComponent(j.owner_id)}&select=data&limit=1`, { headers: authHeaders }).catch(() => null);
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
    const note = { id: crypto.randomUUID(), type: "note", date: today, note: `Repeat visit moved from ${from} to ${d} (the ${from} visit wasn't marked done)` };
    const patch = { scheduledDate: d, commLog: [...(Array.isArray(j.commLog) ? j.commLog : []), note] };
    // Only if nobody changed it meanwhile (same date, still scheduled).
    const up = await fetch(`${SUPABASE_URL}/rest/v1/jobs?id=eq.${encodeURIComponent(j.id)}&scheduledDate=eq.${encodeURIComponent(from)}&status=eq.scheduled`, {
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
export async function ensureNextTrashVisits(authHeaders: Record<string, string>, budgetMs = 8000): Promise<{ booked: number }> {
  const deadline = Date.now() + budgetMs;
  const out = { booked: 0 };
  const since = new Date(Date.now() - 3 * 86400000).toISOString();
  const doneRes = await fetch(`${SUPABASE_URL}/rest/v1/jobs?serviceCategory=eq.trash_can&status=eq.completed&isRecurring=is.true&completedAt=gte.${encodeURIComponent(since)}&select=*&order=completedAt.desc&limit=2000`, { headers: authHeaders }).catch(() => null);
  const done: any[] = doneRes?.ok ? await doneRes.json().catch(() => []) : [];
  if (!Array.isArray(done) || done.length === 0) return out;
  const openRes = await fetch(`${SUPABASE_URL}/rest/v1/jobs?serviceCategory=eq.trash_can&status=in.(scheduled,in_progress)&select=customerId,owner_id&limit=10000`, { headers: authHeaders }).catch(() => null);
  const open: any[] = openRes?.ok ? await openRes.json().catch(() => []) : [];
  if (!Array.isArray(open)) return out;
  const hasOpen = new Set(open.map(o => `${o.owner_id}|${o.customerId}`));
  // Never re-book a customer taken off the schedule (a cancelled stop) or deleted.
  const custIds = [...new Set(done.map(j => j.customerId).filter(Boolean))];
  const offRes = await fetch(`${SUPABASE_URL}/rest/v1/jobs?serviceCategory=eq.trash_can&status=eq.cancelled&customerId=in.(${custIds.map(encodeURIComponent).join(",")})&select=customerId,owner_id&limit=5000`, { headers: authHeaders }).catch(() => null);
  const off: any[] = offRes?.ok ? await offRes.json().catch(() => null) : null;
  const custRes = await fetch(`${SUPABASE_URL}/rest/v1/customers?id=in.(${custIds.map(encodeURIComponent).join(",")})&select=id,owner_id&limit=5000`, { headers: authHeaders }).catch(() => null);
  const custs: any[] = custRes?.ok ? await custRes.json().catch(() => null) : null;
  if (!Array.isArray(off) || !Array.isArray(custs)) return out; // can't check safely: do nothing
  const stopped = new Set(off.map(o => `${o.owner_id}|${o.customerId}`));
  const exists = new Set(custs.map(c => `${c.owner_id}|${c.id}`));
  const seen = new Set<string>();
  for (const j of done) {
    if (Date.now() > deadline) break;
    const key = `${j.owner_id}|${j.customerId}`;
    if (!j.customerId || !j.owner_id || hasOpen.has(key) || seen.has(key) || stopped.has(key) || !exists.has(key)) continue;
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
      const ins = await fetch(`${SUPABASE_URL}/rest/v1/jobs`, { method: "POST", headers: { ...authHeaders, "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify(body) }).catch(() => null);
      if (ins?.ok) { out.booked++; hasOpen.add(key); break; }
      const msg = ins ? await ins.text().catch(() => "") : "";
      const m = msg.match(/Could not find the '([^']+)' column/);
      if (!m || !(m[1] in body)) { console.warn("[ensureNextTrashVisits] insert failed:", ins?.status, msg.slice(0, 160)); break; }
      const { [m[1]]: _gone, ...rest } = body; body = rest;
    }
  }
  return out;
}

export async function runTrashDayTexts(
  authHeaders: Record<string, string>,
  serviceRoleKey: string,
  getTwilio: (ownerId: string) => Promise<Twilio | null>,
  budgetMs = 20000,
): Promise<{ sent: number; failed: number; owners: number; errors: string[] }> {
  const deadline = Date.now() + budgetMs;
  const out = { sent: 0, failed: 0, owners: 0, errors: [] as string[] };
  const jobsRes = await fetch(`${SUPABASE_URL}/rest/v1/jobs?serviceCategory=eq.trash_can&status=in.(scheduled,in_progress)&select=*&limit=5000`, { headers: authHeaders }).catch(() => null);
  const jobs: any[] = jobsRes?.ok ? await jobsRes.json().catch(() => []) : [];
  if (!Array.isArray(jobs) || jobs.length === 0) return out;
  const byOwner = new Map<string, any[]>();
  for (const j of jobs) { if (j?.owner_id) (byOwner.get(j.owner_id) || byOwner.set(j.owner_id, []).get(j.owner_id)!).push(j); }

  for (const [ownerId, ownerJobs] of byOwner) {
    if (Date.now() > deadline) break;
    const sRes = await fetch(`${SUPABASE_URL}/rest/v1/app_settings?owner_id=eq.${encodeURIComponent(ownerId)}&select=data&limit=1`, { headers: authHeaders }).catch(() => null);
    const sRows = sRes?.ok ? await sRes.json().catch(() => []) : [];
    const settings = (Array.isArray(sRows) && sRows[0]?.data) || {};
    let now: { day: string; hour: number };
    try { now = localParts(settings.timeZone || "America/New_York"); } catch { now = localParts("America/New_York"); }
    const holidays: string[] = Array.isArray(settings.trashCanHolidayDates) ? settings.trashCanHolidayDates : [];
    const company = settings.companyName || "us";
    let countedOwner = false;
    let twilio: Twilio | null | undefined;
    for (const pass of PASSES) {
      if (Date.now() > deadline) break;
      if (!pass.on(settings) || now.hour < pass.fromHour || now.hour >= pass.toHour) continue;
      const target = addDays(now.day, pass.daysAhead);
      // A date the owner listed as a holiday has no cleanings.
      if (holidays.includes(target)) continue;
      const stops = ownerJobs.filter(j => trashStopOn(j, target));
      if (stops.length === 0) continue;
      if (!countedOwner) { out.owners++; countedOwner = true; }
      if (twilio === undefined) twilio = await getTwilio(ownerId);
      if (!twilio) { out.errors.push(`owner ${ownerId}: Twilio not set up`); break; }
      const custIds = [...new Set(stops.map(j => j.customerId).filter(Boolean))];
      const cRes = await fetch(`${SUPABASE_URL}/rest/v1/customers?owner_id=eq.${encodeURIComponent(ownerId)}&id=in.(${custIds.map(encodeURIComponent).join(",")})&select=id,firstName,lastName,phone,smsOptOut,isTestClient`, { headers: authHeaders }).catch(() => null);
      const custs: any[] = cRes?.ok ? await cRes.json().catch(() => []) : [];
      const template = pass.template(settings);
      const accountSid = await twilioAccountSid(twilio.sid, twilio.token);
      const auth = `Basic ${btoa(`${twilio.sid}:${twilio.token}`)}`;
      for (const c of custs) {
        if (Date.now() > deadline) break;
        if (!c?.phone || c.smsOptOut || c.isTestClient) continue;
        const claimId = `${c.id}@${target}`;
        const claimRes = await fetch(`${SUPABASE_URL}/rest/v1/owner_records?on_conflict=owner_id,kind,id`, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=representation" },
          body: JSON.stringify({ owner_id: ownerId, kind: pass.kind, id: claimId, data: { customerId: c.id, date: target, status: "sending" } }),
        }).catch(() => null);
        const claimed = claimRes?.ok ? await claimRes.json().catch(() => []) : [];
        if (!Array.isArray(claimed) || claimed.length === 0) continue; // already sent (or being sent)
        const body = template.replace(/\{first\}/g, c.firstName || "there").replace(/\{company\}/g, company).replace(/\{weekday\}/g, weekdayName(target));
        const params = new URLSearchParams({ To: toE164(c.phone) || c.phone, From: twilio.from, Body: body });
        const smsRes = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
          method: "POST", headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" }, body: params.toString(),
        }).catch(() => null);
        const recUrl = `${SUPABASE_URL}/rest/v1/owner_records?owner_id=eq.${encodeURIComponent(ownerId)}&kind=eq.${pass.kind}&id=eq.${encodeURIComponent(claimId)}`;
        if (smsRes?.ok) {
          out.sent++;
          await fetch(recUrl, { method: "PATCH", headers: { ...authHeaders, "Content-Type": "application/json" }, body: JSON.stringify({ data: { customerId: c.id, date: target, status: "sent", sentAt: new Date().toISOString() }, updated_at: new Date().toISOString() }) }).catch(() => {});
          await logSmsToInbox(serviceRoleKey, { ownerId, phone: c.phone, name: `${c.firstName || ""} ${c.lastName || ""}`.trim(), customerId: c.id, body }).catch(() => {});
        } else {
          out.failed++;
          const detail = smsRes ? await smsRes.text().catch(() => "") : "network";
          out.errors.push(`${c.id}: Twilio ${smsRes?.status ?? "network"} ${detail.slice(0, 120)}`);
          // Twilio refused this number for good (21211 invalid, 21610 replied STOP): keep the claim so it isn't retried every 10 minutes.
          if (!/"code":\s*(21211|21610|21614)/.test(detail)) await fetch(recUrl, { method: "DELETE", headers: authHeaders }).catch(() => {});
        }
      }
    }
  }
  return out;
}
