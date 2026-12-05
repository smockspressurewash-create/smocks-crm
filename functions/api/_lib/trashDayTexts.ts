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
import { computeNextRecurringDate } from "../../../src/lib/recurrence";
import { visitOpen, visitOnDay, visitStarted, visitAttended, visitCansNotOut, visitFinished, visitDay, liveTrashRows, firstRepeatOnOrAfter, nextVisitDate, buildNextVisit } from "../../../src/lib/trashVisits";

const SUPABASE_URL = "https://boaqaihymgmrhnjtiqrs.supabase.co";
type Twilio = { sid: string; token: string; from: string };

export const DEFAULT_TRASH_DAY_MESSAGE = "Hi {first}! Just a reminder that your trash can cleaning with {company} is today. Please leave your cans out after pickup. Reply STOP to opt out.";

const ymd = (d: Date) => d.toISOString().slice(0, 10);

// Repeat dates, and which rows are stops still to come: the same rules as the
// app (src/lib/recurrence.ts, src/lib/trashVisits.ts). This used to be a
// copy of the date math, and the copy kept a bug after the app's was fixed.
export const nextRepeatDate = (job: any, fromDateStr: string): string => computeNextRecurringDate(job, fromDateStr);

// True when this trash can job has a stop on `day` (YYYY-MM-DD): its own date
// or one of its repeats. Cancelled, finished and unassigned jobs never do.
// Which rows count at all (not one a crew started and never closed, not a
// leftover next to a booked visit) is liveTrashRows' job, see runTrashDayTexts.
export const trashStopOn = (job: any, day: string): boolean => {
  if (!visitOpen(job) || job.dayAssignmentConfirmed === false) return false;
  return visitOnDay(job, day);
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
//
// BUG FIX (trash audit 2026-12-05) — "missed" only looked at the status. A
// stop that was finished (finish time saved) but whose status an old copy of
// the job flipped back, or one the crew had arrived at, counted as missed and
// was moved to its next date, so the visit that happened vanished from its
// day and the customer's next visit could be booked a second time. A stop
// marked "Cans not out" (still "scheduled") was moved too, carrying its fee,
// so at the next visit the crew's "Cans not out" said "already sent". Only a
// stop nobody went to (not started, finished or marked cans not out) moves
// now, and never when the customer already has a visit coming (that would
// book them twice).
export async function rollForwardTrashStops(
  authHeaders: Record<string, string>,
  budgetMs = 8000,
  budget: SubrequestBudget = unlimitedBudget(),
  maxMoves = Number.MAX_SAFE_INTEGER,
): Promise<{ moved: number; more: boolean }> {
  const deadline = Date.now() + budgetMs;
  const out = { moved: 0, more: false };
  if (!budget.has(2)) { out.more = true; return out; }
  // Only rows dated before tomorrow (UTC) can be in the past in a US time zone.
  const before = addDays(ymd(new Date()), 1);
  const res = await budget.fetch(`${SUPABASE_URL}/rest/v1/jobs?serviceCategory=eq.trash_can&status=eq.scheduled&isRecurring=is.true&scheduledDate=lt.${before}&select=*&order=scheduledDate.asc&limit=5000`, { headers: authHeaders }).catch(() => null);
  const all: any[] = res?.ok ? await res.json().catch(() => []) : [];
  // Finished or started stops are not missed ones.
  const rows = (Array.isArray(all) ? all : []).filter(j => j && !visitFinished(j) && !visitAttended(j));
  if (rows.length === 0) return out;
  // Every customer's open visits from yesterday (UTC) on, to never move a stop
  // onto a customer who already has a visit coming. Can't read them: move nothing.
  const openRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/jobs?serviceCategory=eq.trash_can&status=in.(scheduled,in_progress)&scheduledDate=gte.${addDays(ymd(new Date()), -1)}&select=id,owner_id,customerId,scheduledDate,status,completedAt&limit=10000`, { headers: authHeaders }).catch(() => null);
  const open: any[] | null = openRes?.ok ? await openRes.json().catch(() => null) : null;
  if (!Array.isArray(open)) { out.more = true; return out; }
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
    const from = visitDay(j);
    if (!from || from >= today) continue;
    // The customer already has a visit today or later: this stop is a leftover.
    if (open.some(o => o.id !== j.id && o.owner_id === j.owner_id && o.customerId === j.customerId && !o.completedAt && visitDay(o) >= today)) continue;
    const d = firstRepeatOnOrAfter(j, today);
    if (!d || d < today) continue;
    if (!budget.has(1)) { out.more = true; break; }
    const note = { id: crypto.randomUUID(), type: "note", date: today, note: `Repeat visit moved from ${from} to ${d} (the ${from} visit wasn't marked done)` };
    const patch = { scheduledDate: d, commLog: [...(Array.isArray(j.commLog) ? j.commLog : []), note] };
    // Only if nobody changed it meanwhile (same date, still scheduled, not started or finished).
    const up = await budget.fetch(`${SUPABASE_URL}/rest/v1/jobs?id=eq.${encodeURIComponent(j.id)}&scheduledDate=eq.${encodeURIComponent(from)}&status=eq.scheduled&completedAt=is.null&arrivedAt=is.null`, {
      method: "PATCH", headers: { ...authHeaders, "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(patch),
    }).catch(() => null);
    const changed = up?.ok ? await up.json().catch(() => []) : [];
    if (Array.isArray(changed) && changed.length > 0) { out.moved++; open.push({ id: j.id, owner_id: j.owner_id, customerId: j.customerId, scheduledDate: d, status: "scheduled" }); }
  }
  return out;
}

// OWNER REPORT (2026-12-02): stops finished from the home page showed "Off
// schedule" — the next quarterly visit never saved. For every repeating trash
// can customer whose latest visit is done (or was started and never closed)
// and who has no visit coming, book the next visit: a copy of that visit on
// its next repeat date, visit-only fields cleared (lib/trashVisits.ts). Runs
// with the scheduler; one per customer.
//
// BUG FIX (trash audit 2026-12-05) — it only looked at visits with status
// "completed" AND a finish time from the last 3 days. Finishes saved without
// a finish time (Crew page, Jobs page swipe or bulk change, the app's
// end-of-day sweep), finishes whose status was flipped back to "in progress",
// and stops left "in progress" after "Cans not out" never got a next visit,
// and those customers dropped off the schedule. Such a leftover also counted
// as a visit still to come, and any cancelled trash job (even an old skipped
// one) blocked the customer for good. It now goes by the visit's date (last
// 21 days), counts finished and started-but-never-closed visits, and only a
// cancellation after the latest visit means "taken off the schedule".
export const NEXT_VISIT_LOOKBACK_DAYS = 21;
export async function ensureNextTrashVisits(
  authHeaders: Record<string, string>,
  budgetMs = 8000,
  budget: SubrequestBudget = unlimitedBudget(),
  maxBooks = Number.MAX_SAFE_INTEGER,
): Promise<{ booked: number; more: boolean }> {
  const deadline = Date.now() + budgetMs;
  const out = { booked: 0, more: false };
  if (!budget.has(5)) { out.more = true; return out; }
  const utcToday = ymd(new Date());
  const since = addDays(utcToday, -NEXT_VISIT_LOOKBACK_DAYS);
  // Recent visits that were finished or started (any status but cancelled).
  const doneRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/jobs?serviceCategory=eq.trash_can&isRecurring=is.true&status=in.(completed,in_progress,scheduled)&scheduledDate=gte.${since}&scheduledDate=lt.${addDays(utcToday, 1)}&select=*&order=scheduledDate.desc&limit=2000`, { headers: authHeaders }).catch(() => null);
  const recent: any[] = doneRes?.ok ? await doneRes.json().catch(() => []) : [];
  const done = (Array.isArray(recent) ? recent : []).filter(j => j?.customerId && j.owner_id && (visitFinished(j) || visitAttended(j)));
  if (done.length === 0) return out;
  const openRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/jobs?serviceCategory=eq.trash_can&status=in.(scheduled,in_progress)&select=id,customerId,owner_id,scheduledDate,status,completedAt,arrivedAt,inconvenienceFeeCharged,inconvenienceFeePendingConfirmation&limit=10000`, { headers: authHeaders }).catch(() => null);
  const open: any[] | null = openRes?.ok ? await openRes.json().catch(() => null) : null;
  if (!Array.isArray(open)) return out; // can't check safely: do nothing
  // Owners' local "today" (their time zone), read once per owner.
  const todayOf = new Map<string, string>();
  for (const owner of new Set(done.map(j => j.owner_id))) {
    if (!budget.has(4)) { out.more = true; return out; }
    const sRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/app_settings?owner_id=eq.${encodeURIComponent(owner)}&select=data&limit=1`, { headers: authHeaders }).catch(() => null);
    const sRows = sRes?.ok ? await sRes.json().catch(() => []) : [];
    const tz = (Array.isArray(sRows) && sRows[0]?.data?.timeZone) || "America/New_York";
    try { todayOf.set(owner, localParts(tz).day); } catch { todayOf.set(owner, localParts("America/New_York").day); }
  }
  const keyOf = (j: any) => `${j.owner_id}|${j.customerId}`;
  // A visit still to come: not finished, and either not started or dated today or later.
  const coming = new Set(open.filter(o => {
    const today = todayOf.get(o.owner_id) || utcToday;
    return !visitFinished(o) && (!visitAttended(o) || visitDay(o) >= today);
  }).map(keyOf));
  // Each customer's latest visit that happened (finished, or started in the past).
  const latest = new Map<string, any>();
  for (const j of done) {
    const today = todayOf.get(j.owner_id) || utcToday;
    if (!visitFinished(j) && visitDay(j) >= today) continue; // started today: the crew may still finish it
    const k = keyOf(j);
    if (coming.has(k)) continue;
    const cur = latest.get(k);
    if (!cur || visitDay(j) > visitDay(cur)) latest.set(k, j);
  }
  if (latest.size === 0) return out;
  const custIds = [...new Set([...latest.values()].map(j => j.customerId))];
  const offRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/jobs?serviceCategory=eq.trash_can&status=eq.cancelled&customerId=in.(${custIds.map(encodeURIComponent).join(",")})&select=customerId,owner_id,scheduledDate,cancelReason&limit=5000`, { headers: authHeaders }).catch(() => null);
  const off: any[] | null = offRes?.ok ? await offRes.json().catch(() => null) : null;
  const custRes = await budget.fetch(`${SUPABASE_URL}/rest/v1/customers?id=in.(${custIds.map(encodeURIComponent).join(",")})&select=id,owner_id&limit=5000`, { headers: authHeaders }).catch(() => null);
  const custs: any[] | null = custRes?.ok ? await custRes.json().catch(() => null) : null;
  if (!Array.isArray(off) || !Array.isArray(custs)) return out; // can't check safely: do nothing
  const exists = new Set(custs.map(c => `${c.owner_id}|${c.id}`));
  outer: for (const [key, j] of latest) {
    if (!exists.has(key)) continue; // customer deleted
    // Taken off the schedule: a visit cancelled after the latest one (or on
    // its day by "Take off schedule"). A skipped leftover doesn't count.
    const last = visitDay(j);
    const stopped = off.some(o => `${o.owner_id}|${o.customerId}` === key && !/^Skipped/i.test(String(o.cancelReason || ""))
      && (visitDay(o) > last || (visitDay(o) === last && /Removed from trash can schedule/i.test(String(o.cancelReason || "")))));
    if (stopped) continue;
    const today = todayOf.get(j.owner_id) || utcToday;
    const nextDate = nextVisitDate(j, today);
    if (!nextDate) continue;
    if (Date.now() > deadline || out.booked >= maxBooks || !budget.has(1)) { out.more = true; break; }
    const what = visitFinished(j) ? "visit" : visitStarted(j) ? "visit (started, never marked done)" : visitCansNotOut(j) ? "visit (cans not out)" : "visit";
    const row: any = buildNextVisit(j, nextDate, crypto.randomUUID());
    row.commLog = [{ id: crypto.randomUUID(), type: "note", date: today, note: `Next visit booked automatically after the ${last} ${what}` }];
    row.createdAt = new Date().toISOString();
    let body = row;
    for (let i = 0; i < 8; i++) {
      // Out of requests mid-retry: nothing was saved, so the next run books it.
      if (!budget.has(1)) { out.more = true; break outer; }
      const ins = await budget.fetch(`${SUPABASE_URL}/rest/v1/jobs`, { method: "POST", headers: { ...authHeaders, "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify(body) }).catch(() => null);
      if (ins?.ok) { out.booked++; break; }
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
    // BUG FIX (trash audit 2026-12-05) — every open row counted, so a past
    // stop the crew started (or finished, then flipped back) kept "repeating"
    // and its customer got texts for a day no crew list had them on, and a
    // leftover old row next to a skipped visit texted the skipped day. Only
    // the real schedule (lib/trashVisits.ts liveTrashRows) gets texts, and
    // never a stop the crew is already at.
    const live = liveTrashRows(ownerJobs, now.day).filter(j => !visitStarted(j));
    for (const pass of PASSES) {
      if (!pass.on(settings) || now.hour < pass.fromHour || now.hour >= pass.toHour) continue;
      const target = addDays(now.day, pass.daysAhead);
      // A date the owner listed as a holiday has no cleanings.
      if (holidays.includes(target)) continue;
      const stops = live.filter(j => trashStopOn(j, target));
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
