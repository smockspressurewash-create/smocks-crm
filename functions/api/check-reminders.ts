// check-reminders.ts — sends any Alfred SMS reminders (see
// functions/api/_lib/alfredSmsAgent.ts's set_reminder tool) that are now due.
//
// Cloudflare PAGES Functions (this deployment) have no built-in Cron
// Trigger — that's a Workers-only feature requiring a wrangler.toml this
// project deliberately doesn't have (see CLAUDE.md). So this endpoint needs
// something OUTSIDE Cloudflare pinging it on a schedule:
//
// 1. Supabase pg_cron calls it every 5 minutes (migration 0113); the GitHub
//    Actions Scheduler workflow is a backup (GitHub runs it far less often
//    than its cron says). cron-job.org or anything else that can hit a URL
//    works too.
// 2. Point it at: https://<your-domain>/api/check-reminders
// 3. Every 5 minutes is plenty — reminders just fire up to 5 minutes late,
//    never early (a reminder due at 2:00pm sent at 2:03pm is fine; this
//    endpoint only ever sends what's ALREADY due when it runs).
//
// Optional hardening: set REMINDERS_CRON_SECRET in Cloudflare Pages env vars
// and have your pinger call /api/check-reminders?key=<that value> — without
// it, this endpoint is still safe to leave open (it only ever sends
// reminders that already exist and are already due; nothing a caller
// controls), just slightly more guessable as an endpoint to hit repeatedly
// (harmless — sending an already-sent reminder again is prevented by the
// `sent` flag, checked and set atomically per-row below).
//
// BUG FIX (2026-12-05) — "HTTP 500, error code: 1101" on busy runs. Cloudflare
// allows a fixed number of outbound requests per call (50 on the Free plan).
// Trash day texts used ~4 per customer, so on a morning with dozens of stops
// the limit ran out mid-run: every later request threw "Too many
// subrequests", the trash code swallowed it, and then the unguarded
// alfred_reminders read threw and Cloudflare answered 1101 (and the model
// watch, running alongside, ate from the same allowance). Now:
//   - every stage runs inside its own try/catch, so one failing stage never
//     stops the others; the response lists each stage's result or error;
//   - all stages spend from one counted budget (SUBREQUEST_LIMIT env var,
//     default 45, under the Free plan's 50) and stop before it runs out;
//     texts are claimed before sending, so whatever didn't fit goes out on
//     the next run and nothing is sent twice;
//   - the model watch only starts when the run was quiet enough to leave it
//     room, after everything else.
import { twilioAccountSid } from "./_lib/twilioAccount";
import { runModelWatch } from "./_lib/modelWatch";
import { getOwnerSecrets } from "./_lib/ownerSecrets";
import { continueBulkSends, toE164 } from "./_lib/bulkTextSend";
import { runBirthdayOffers } from "./_lib/birthdayOffers";
import { runTrashDayTexts, rollForwardTrashStops, ensureNextTrashVisits } from "./_lib/trashDayTexts";
import { createSubrequestBudget, type SubrequestBudget } from "./_lib/subrequestBudget";

const SUPABASE_URL = "https://boaqaihymgmrhnjtiqrs.supabase.co";
const DEFAULT_SUBREQUEST_LIMIT = 45;
// What a full model watch can use; it only runs when this much is left.
const MODEL_WATCH_ROOM = 33;
// Most missed repeat visits moved / next visits booked per run (the rest next run).
const MAX_ROLL_FORWARD = 10;
const MAX_NEXT_VISITS = 5;

const json = (body: any, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const errText = (e: any) => String(e?.message || e || "error").slice(0, 200);

type Ctx = { request: Request; env: Record<string, string>; waitUntil?: (p: Promise<any>) => void };

export const onRequest = async (context: Ctx) => {
  // Last line of defence: never let Cloudflare answer 1101.
  try {
    return await run(context);
  } catch (e: any) {
    console.warn("[check-reminders] unexpected failure:", errText(e));
    return json({ ok: false, error: errText(e) });
  }
};

async function run(context: Ctx): Promise<Response> {
  const serviceRoleKey = context.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceRoleKey) return json({ error: "SUPABASE_SERVICE_ROLE_KEY not configured" }, 500);
  const secret = context.env.REMINDERS_CRON_SECRET;
  // BUG FIX (audit 2026-11-17) — with REMINDERS_CRON_SECRET unset, anyone
  // could hit this URL and set off reminder, bulk and birthday texts plus a
  // model watch. Fail closed until the secret is configured (same as the
  // model-watch fix).
  // Follow-up (2026-11-30): failing closed stopped every reminder, bulk text
  // and birthday text, because the secret was never set in Cloudflare. This
  // endpoint only sends what is already due and claims each row before
  // sending, so a stranger calling it can't send anything early or twice.
  // Run without a key until the secret is set; require it once it is.
  const key = new URL(context.request.url).searchParams.get("key");
  if (secret && key !== secret) return json({ error: "Invalid key" }, 403);

  const limit = Math.max(10, Math.floor(Number(context.env.SUBREQUEST_LIMIT) || DEFAULT_SUBREQUEST_LIMIT));
  const budget = createSubrequestBudget(limit);
  const f = budget.fetch;
  const headers = { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` };

  // One read of each business's settings / Twilio login per run, shared by every stage.
  const settingsCache = new Map<string, any>();
  const getSettings = async (ownerId: string) => {
    if (settingsCache.has(ownerId)) return settingsCache.get(ownerId);
    const res = await f(`${SUPABASE_URL}/rest/v1/app_settings?owner_id=eq.${encodeURIComponent(ownerId)}&select=data&limit=1`, { headers });
    const rows = await res.json().catch(() => []);
    const s = Array.isArray(rows) ? rows[0]?.data || null : null;
    settingsCache.set(ownerId, s);
    return s;
  };
  const companyFor = async (ownerId: string) => ((await getSettings(ownerId).catch(() => null))?.companyName) || "us";
  const twilioCache = new Map<string, { sid: string; token: string; from: string } | null>();
  const twilioFor = async (ownerId: string) => {
    if (twilioCache.has(ownerId)) return twilioCache.get(ownerId)!;
    const s = await getOwnerSecrets(ownerId, serviceRoleKey, f); // throws when out of budget: not cached
    const tw = s?.twilioAccountSid && s?.twilioAuthToken && s?.twilioFromNumber ? { sid: s.twilioAccountSid, token: s.twilioAuthToken, from: s.twilioFromNumber } : null;
    twilioCache.set(ownerId, tw);
    return tw;
  };

  // Each stage: its own try/catch, its request count, its result or error.
  const stages: Record<string, any> = {};
  const stage = async <T extends Record<string, any>>(name: string, fn: () => Promise<T>): Promise<T | null> => {
    const before = budget.used();
    const t0 = Date.now();
    try {
      const r = await fn();
      stages[name] = { ok: true, requests: budget.used() - before, ms: Date.now() - t0, ...r };
      return r;
    } catch (e: any) {
      console.warn(`[check-reminders] ${name} failed:`, errText(e));
      stages[name] = { ok: false, requests: budget.used() - before, ms: Date.now() - t0, error: errText(e) };
      return null;
    }
  };

  // 1. Alfred reminders (cheap, and the owner asked for them at a set time).
  const reminders = await stage("reminders", () => sendDueReminders(budget, headers, getSettings, twilioFor));
  // 2. Missed repeat visits move to their next date, and finished repeat
  //    visits get their next one booked, so today's texts, the home page and
  //    Google Calendar all see today's real stops.
  const rolled = await stage("rollForward", () => rollForwardTrashStops(headers, 8000, budget, MAX_ROLL_FORWARD));
  const booked = await stage("nextVisits", () => ensureNextTrashVisits(headers, 8000, budget, MAX_NEXT_VISITS));
  // 3. "Your trash can cleaning is today / tomorrow" texts (_lib/trashDayTexts.ts).
  const trashRun = await stage("trashDayTexts", async () => {
    const r = await runTrashDayTexts(headers, serviceRoleKey, twilioFor, 20000, budget);
    if (r.errors.length) console.warn("[check-reminders] trash day texts:", r.errors.slice(0, 20).join(" | "));
    // Counts only: this endpoint can be called without a key.
    return { sent: r.sent, failed: r.failed, owners: r.owners, left: r.left, errorCount: r.errors.length };
  });
  // 4. Owner-approved bulk texts that didn't fit in one go (_lib/bulkTextSend.ts)
  //    and birthday coupons (_lib/birthdayOffers.ts). Both need migration 0103.
  const bulk = await stage("bulk", () => continueBulkSends(headers, twilioFor, 20000, budget));
  const birthdays = await stage("birthdays", async () => {
    const r = await runBirthdayOffers(headers, twilioFor, companyFor, budget);
    if (r.errors.length) console.warn("[check-reminders] birthdays:", r.errors.slice(0, 20).join(" | "));
    return { sent: r.sent, more: !!r.more, errorCount: r.errors.length };
  });

  // 5. Model watch (_lib/modelWatch.ts): checks AI models and swaps retired
  //    ones at most every 6 hours. It makes its own requests from the same
  //    Cloudflare allowance, so it only starts on a quiet run, after the rest
  //    is done, and finishes in the background.
  if (limit - budget.used() >= MODEL_WATCH_ROOM) {
    const watch = runModelWatch(context.env).catch((e: any) => console.warn("[check-reminders] model watch failed:", errText(e)));
    if (context.waitUntil) context.waitUntil(watch);
    stages.modelWatch = { ok: true, started: true };
  } else {
    stages.modelWatch = { ok: true, started: false, reason: "busy run; next quiet run checks the models" };
  }

  const trashDay = {
    sent: trashRun?.sent ?? 0, failed: trashRun?.failed ?? 0, owners: trashRun?.owners ?? 0, left: trashRun?.left ?? 0,
    rolledForward: rolled?.moved ?? 0, nextVisitsBooked: booked?.booked ?? 0,
  };
  const ok = Object.values(stages).every((s: any) => s.ok);
  return json({
    ok,
    sent: reminders?.sent ?? 0, errors: reminders?.errors ?? [], remindersLeft: reminders?.left ?? 0,
    bulk: bulk ?? { sent: 0, owners: 0 }, birthdays: birthdays ?? { sent: 0 }, trashDay,
    requests: { used: budget.used(), limit },
    stages,
  });
}

// Requests one reminder can take: settings, claim, Twilio login, send, reschedule.
const PER_REMINDER = 5;

async function sendDueReminders(
  budget: SubrequestBudget,
  headers: Record<string, string>,
  getSettings: (ownerId: string) => Promise<any>,
  twilioFor: (ownerId: string) => Promise<{ sid: string; token: string; from: string } | null>,
): Promise<{ sent: number; left: number; errors: string[] }> {
  const f = budget.fetch;
  const dueRes = await f(`${SUPABASE_URL}/rest/v1/alfred_reminders?sent=eq.false&due_at=lte.${encodeURIComponent(new Date().toISOString())}&select=id,owner_id,phone,message,due_at,recurring&order=due_at.asc&limit=200`, { headers });
  const due = await dueRes.json().catch(() => []);
  if (!Array.isArray(due) || due.length === 0) return { sent: 0, left: 0, errors: [] };

  // FEATURE — owner-configurable "don't bother me" window (Settings →
  // Notifications → Alfred Quiet Hours): quiet hours/weekends/vacation mode.
  // Local HH:MM is converted to UTC minutes-since-midnight client-side at
  // save time (see SettingsModal.tsx) using the browser's own offset, since
  // there's no stored per-owner IANA timezone anywhere in this app — accepts
  // being off by an hour right around a DST transition as a fair tradeoff
  // for not needing a whole timezone-database dependency for this.
  const isQuietNow = (s: any): boolean => {
    if (!s?.alfredDndEnabled && !s?.alfredVacationMode) return false;
    const now = new Date();
    if (s?.alfredVacationMode) {
      const until = s.alfredVacationUntil ? new Date(s.alfredVacationUntil + "T23:59:59Z") : null;
      if (!until || now <= until) return true;
    }
    if (!s?.alfredDndEnabled) return false;
    const day = now.getUTCDay(); // 0 = Sunday, 6 = Saturday
    if (s.alfredDndWeekends && (day === 0 || day === 6)) return true;
    const startMin = Number(s.alfredDndStartUtcMin);
    const endMin = Number(s.alfredDndEndUtcMin);
    if (!Number.isFinite(startMin) || !Number.isFinite(endMin)) return false;
    const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
    return startMin <= endMin ? (nowMin >= startMin && nowMin < endMin) : (nowMin >= startMin || nowMin < endMin);
  };
  // Next quiet-hours end, in minutes-of-day (UTC) — used to push a deferred
  // reminder to right after quiet hours end rather than dropping it.
  const nextQuietEnd = (s: any): Date => {
    const now = new Date();
    if (s?.alfredVacationMode && s.alfredVacationUntil) {
      const d = new Date(s.alfredVacationUntil + "T23:59:59Z");
      d.setUTCMinutes(d.getUTCMinutes() + 1);
      return d;
    }
    const endMin = Number(s?.alfredDndEndUtcMin);
    const d = new Date(now);
    if (Number.isFinite(endMin)) {
      d.setUTCHours(Math.floor(endMin / 60), endMin % 60, 0, 0);
      if (d <= now) d.setUTCDate(d.getUTCDate() + 1);
    } else {
      d.setUTCHours(d.getUTCHours() + 1); // vacation mode w/ no end date: just retry in an hour
    }
    return d;
  };

  let sentCount = 0;
  const errors: string[] = [];
  let left = 0;
  for (const r of due) {
    // Out of requests: still unclaimed (sent:false), so the next run sends it.
    if (!budget.has(PER_REMINDER)) { left++; continue; }
    // Check quiet hours BEFORE claiming, so a deferred reminder stays
    // unclaimed (sent:false) and gets picked up again once quiet hours end.
    let sPre: any;
    // Can't read the quiet-hours setting: leave it unclaimed for the next run
    // rather than risk texting during quiet hours.
    try { sPre = await getSettings(r.owner_id); } catch { left++; continue; }
    if (isQuietNow(sPre)) {
      await f(`${SUPABASE_URL}/rest/v1/alfred_reminders?id=eq.${encodeURIComponent(r.id)}`, {
        method: "PATCH", headers: { ...headers, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify({ due_at: nextQuietEnd(sPre).toISOString() }),
      }).catch(() => {});
      continue;
    }

    // Claim this row FIRST (sent:true) so two overlapping cron calls can
    // never double-send the same reminder — same idea as the webhook's
    // MessageSid dedup, just via a flag instead of an id check.
    const claim = await f(`${SUPABASE_URL}/rest/v1/alfred_reminders?id=eq.${encodeURIComponent(r.id)}&sent=eq.false`, {
      method: "PATCH", headers: { ...headers, "Content-Type": "application/json", Prefer: "return=representation" },
      body: JSON.stringify({ sent: true }),
    }).catch(() => null);
    const claimed = claim?.ok ? await claim.json().catch(() => []) : [];
    if (!Array.isArray(claimed) || claimed.length === 0) continue; // another run already claimed it

    // BUG FIX (integration audit 2026-11-13) — the next due time used to be
    // "old due + 1 day/week" once, which after downtime could still be in
    // the past and fire a burst of catch-up texts. Step forward until it's
    // actually in the future.
    const isRecurring = r.recurring === "daily" || r.recurring === "weekly";
    const nextOccurrence = (): string => {
      const next = new Date(r.due_at);
      const now = Date.now();
      do { next.setDate(next.getDate() + (r.recurring === "daily" ? 1 : 7)); } while (next.getTime() <= now);
      return next.toISOString();
    };
    // BUG FIX (integration audit 2026-11-13) — the row is claimed (sent:true)
    // before sending, so a failed send used to leave it "sent" forever and a
    // recurring reminder never came back. On failure, a recurring reminder
    // moves to its next occurrence and a one-off is unclaimed and retried in
    // ~15 minutes.
    // retryOneOff=false: Twilio isn't set up at all, so a one-off reminder
    // would just fail again every 15 minutes forever; leave it claimed.
    const releaseAfterFailure = async (retryOneOff = true) => {
      if (!isRecurring && !retryOneOff) return;
      const patch = isRecurring
        ? { sent: false, due_at: nextOccurrence() }
        : { sent: false, due_at: new Date(Date.now() + 15 * 60 * 1000).toISOString() };
      await f(`${SUPABASE_URL}/rest/v1/alfred_reminders?id=eq.${encodeURIComponent(r.id)}`, {
        method: "PATCH", headers: { ...headers, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify(patch),
      }).catch(() => {});
    };

    // SECURITY FIX — Twilio auth token moved out of app_settings.data into
    // owner_secrets (migration 0085); getSettings() above now only ever
    // returns a masked placeholder for it.
    let tw: { sid: string; token: string; from: string } | null;
    try { tw = await twilioFor(r.owner_id); } catch (e: any) {
      // Couldn't read the login this time (not "not set up"): try again later.
      errors.push(`${r.id}: couldn't read Twilio login (${errText(e)})`);
      await releaseAfterFailure();
      continue;
    }
    if (!tw) {
      errors.push(`${r.id}: Twilio not configured for owner ${r.owner_id}`);
      await releaseAfterFailure(false);
      continue;
    }
    const auth = `Basic ${btoa(`${tw.sid}:${tw.token}`)}`;
    // BUG FIX (integration audit 2026-11-13) — send to the E.164 form of the
    // stored number (e.g. "+1" added to a 10-digit US number); Twilio rejects
    // most other formats.
    const params = new URLSearchParams({ To: toE164(r.phone) || r.phone, From: tw.from, Body: `⏰ Reminder: ${r.message}` });
    const smsRes = await (async () => f(`https://api.twilio.com/2010-04-01/Accounts/${await twilioAccountSid(tw.sid, tw.token, f)}/Messages.json`, {
      method: "POST", headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" }, body: params.toString(),
    }))().catch(() => null);
    if (!smsRes?.ok) {
      errors.push(`${r.id}: Twilio send failed (${smsRes?.status ?? "network"})`);
      await releaseAfterFailure();
      continue;
    }
    sentCount++;

    // Recurring reminders ("from now on, every day...") reschedule
    // themselves for the next occurrence instead of staying done forever —
    // same row, new due_at, unclaimed again. A daily/weekly reminder is
    // meant to repeat indefinitely until the owner cancels it.
    if (isRecurring) {
      await f(`${SUPABASE_URL}/rest/v1/alfred_reminders?id=eq.${encodeURIComponent(r.id)}`, {
        method: "PATCH", headers: { ...headers, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify({ sent: false, due_at: nextOccurrence() }),
      }).catch(() => {});
    }
  }

  return { sent: sentCount, left, errors };
}
