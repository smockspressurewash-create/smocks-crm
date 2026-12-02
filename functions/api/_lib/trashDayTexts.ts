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
export const nextRepeatDate = (job: any, fromDateStr: string): string => {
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
    if (settings.trashDayOfText === false) continue;
    let tz = settings.timeZone || "America/New_York";
    let now: { day: string; hour: number };
    try { now = localParts(tz); } catch { tz = "America/New_York"; now = localParts(tz); }
    if (now.hour < 7 || now.hour >= 18) continue;
    // A date the owner listed as a holiday has no cleanings.
    if (Array.isArray(settings.trashCanHolidayDates) && settings.trashCanHolidayDates.includes(now.day)) continue;
    const todays = ownerJobs.filter(j => trashStopOn(j, now.day));
    if (todays.length === 0) continue;
    out.owners++;
    const twilio = await getTwilio(ownerId);
    if (!twilio) { out.errors.push(`owner ${ownerId}: Twilio not set up`); continue; }
    const custIds = [...new Set(todays.map(j => j.customerId).filter(Boolean))];
    const cRes = await fetch(`${SUPABASE_URL}/rest/v1/customers?owner_id=eq.${encodeURIComponent(ownerId)}&id=in.(${custIds.map(encodeURIComponent).join(",")})&select=id,firstName,lastName,phone,smsOptOut,isTestClient`, { headers: authHeaders }).catch(() => null);
    const custs: any[] = cRes?.ok ? await cRes.json().catch(() => []) : [];
    const company = settings.companyName || "us";
    const template = String(settings.trashDayOfTextMessage || DEFAULT_TRASH_DAY_MESSAGE);
    const accountSid = await twilioAccountSid(twilio.sid, twilio.token);
    const auth = `Basic ${btoa(`${twilio.sid}:${twilio.token}`)}`;
    for (const c of custs) {
      if (Date.now() > deadline) break;
      if (!c?.phone || c.smsOptOut || c.isTestClient) continue;
      const claimId = `${c.id}@${now.day}`;
      const claimRes = await fetch(`${SUPABASE_URL}/rest/v1/owner_records?on_conflict=owner_id,kind,id`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=representation" },
        body: JSON.stringify({ owner_id: ownerId, kind: "trash_day_text", id: claimId, data: { customerId: c.id, date: now.day, status: "sending" } }),
      }).catch(() => null);
      const claimed = claimRes?.ok ? await claimRes.json().catch(() => []) : [];
      if (!Array.isArray(claimed) || claimed.length === 0) continue; // already sent (or being sent) today
      const body = template.replace(/\{first\}/g, c.firstName || "there").replace(/\{company\}/g, company);
      const params = new URLSearchParams({ To: toE164(c.phone) || c.phone, From: twilio.from, Body: body });
      const smsRes = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
        method: "POST", headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" }, body: params.toString(),
      }).catch(() => null);
      const recUrl = `${SUPABASE_URL}/rest/v1/owner_records?owner_id=eq.${encodeURIComponent(ownerId)}&kind=eq.trash_day_text&id=eq.${encodeURIComponent(claimId)}`;
      if (smsRes?.ok) {
        out.sent++;
        await fetch(recUrl, { method: "PATCH", headers: { ...authHeaders, "Content-Type": "application/json" }, body: JSON.stringify({ data: { customerId: c.id, date: now.day, status: "sent", sentAt: new Date().toISOString() }, updated_at: new Date().toISOString() }) }).catch(() => {});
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
  return out;
}
