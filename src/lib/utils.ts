import { supabase } from "./supabase";
import { recurringFreqs, USUAL_CYCLE_TAG, usualCycleDate, computeNextRecurringDate } from "./recurrence";
import { resetVisitFields } from "./trashVisits";
export { USUAL_CYCLE_TAG, usualCycleDate, computeNextRecurringDate };

// ─── Configurable poll interval (EGRESS) ───────────────────────────────────────
// Single source of truth for "how often do the cross-device fallback polls
// re-check Supabase" (jobs/customers/estimates, employees, app_settings,
// Alfred conversations/memory). Clamped so a bad/missing settings value can
// never produce a runaway fast poll (min 30s) or a value so long it stops
// being a meaningful fallback at all (max 600s).
export const DEFAULT_POLL_INTERVAL_MS = 120000;
export const POLL_INTERVAL_OPTIONS = [
  { label: "30 seconds (most responsive, highest egress)", value: 30000 },
  { label: "60 seconds", value: 60000 },
  { label: "120 seconds (recommended)", value: 120000 },
  { label: "300 seconds (lowest egress)", value: 300000 },
] as const;
// BUG FIX — this was owner-editable in Settings, but a user-chosen value here
// has no way to account for what actually drives egress cost (tab count,
// realtime already covering same-device changes, etc.) — the owner has no
// real basis to pick a "correct" number, and a bad pick either wastes egress
// or misses cross-device updates for minutes. Always automatic now: ignores
// any stored override and returns the single recommended interval.
export const getPollIntervalMs = (_settings?: { pollIntervalMs?: number } | null): number => DEFAULT_POLL_INTERVAL_MS;

// ─── Offline job-patch queue (employee portal) ─────────────────────────────────
// FEATURE — "make the employee portal work offline and automatically sync
// when back online." The portal already updates local state optimistically
// on every job write (see EmployeePortal's updateJob), so the UI itself
// already "works" offline — the real gap was that a failed Supabase write
// while offline just got logged to console and forgotten, with no retry
// once connectivity returned. These helpers back a small localStorage queue
// of job patches that failed specifically because the device was offline;
// EmployeePortal flushes it on the browser's `online` event. Patches for
// the same job are merged (last write per field wins), so a checklist
// toggled three times offline replays as one merged write, not three.
const PENDING_JOB_SYNC_KEY = "smocks.pendingJobSync";

export type PendingJobPatch = { jobId: string; patch: Record<string, unknown>; queuedAt: number };

export const getPendingJobPatches = (): PendingJobPatch[] => {
  try { return JSON.parse(localStorage.getItem(PENDING_JOB_SYNC_KEY) || "[]"); } catch { return []; }
};

export const queueOfflineJobPatch = (jobId: string, patch: Record<string, unknown>): void => {
  try {
    const existing = getPendingJobPatches();
    const idx = existing.findIndex(p => p.jobId === jobId);
    if (idx >= 0) {
      // A finish (or cancel) queued earlier is never undone by a start/arrival
      // status queued after it (same rule as lib/jobStatusGuard.ts).
      const prevStatus = existing[idx].patch?.status;
      const merged: Record<string, unknown> = { ...existing[idx].patch, ...patch };
      const reopen = Object.prototype.hasOwnProperty.call(patch, "completedAt") && patch.completedAt === null;
      if ((prevStatus === "completed" || prevStatus === "cancelled") && (patch.status === "in_progress" || patch.status === "scheduled") && !reopen) merged.status = prevStatus;
      existing[idx] = { jobId, patch: merged, queuedAt: Date.now() };
    }
    else existing.push({ jobId, patch, queuedAt: Date.now() });
    localStorage.setItem(PENDING_JOB_SYNC_KEY, JSON.stringify(existing));
  } catch { /* localStorage unavailable — the offline edit still lives in in-memory jobs state for this session */ }
};

export const clearPendingJobPatch = (jobId: string): void => {
  try {
    const remaining = getPendingJobPatches().filter(p => p.jobId !== jobId);
    localStorage.setItem(PENDING_JOB_SYNC_KEY, JSON.stringify(remaining));
  } catch { /* ignore */ }
};

// ─── Job media (Storage-backed photos/videos/signatures) ──────────────────────
// Every Photo/ChecklistPhoto/JobVideo/JobSignOff can carry EITHER a Storage
// `url` (new captures, once the job-media bucket exists — see
// supabase/migrations/0017) OR a legacy inline `dataUrl`/`sigData` (every
// capture before this migration, or any capture where the Storage upload
// failed and fell back). Every render site must call mediaSrc() instead of
// reading .dataUrl directly, or Storage-backed media renders as broken.
export const mediaSrc = (url?: string | null, dataUrl?: string | null): string => url || dataUrl || "";

// Reconstructs a Blob from a data: URL (compressImageFile's output) for upload.
export const dataUrlToBlob = (dataUrl: string): Blob => {
  const [header, b64] = dataUrl.split(",");
  const mime = /data:(.*?);base64/.exec(header)?.[1] || "image/jpeg";
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
};

// ─── Image compression (FIX 6) ────────────────────────────────────────────────
// Job photos are stored as base64 dataURLs directly inside the `jobs.photos`
// JSONB column. An uncompressed phone-camera photo is routinely 3-8MB; each
// upload PATCHes the ENTIRE photos array back to Supabase, so a few full-res
// photos on one job blow past PostgREST/Cloudflare's request-body limit and
// the whole update is rejected — which look exactly like "photos don't sync",
// since nothing in the UI ever reports the failure as a size problem. Downscale
// to a reasonable max dimension and re-encode as JPEG before ever touching
// Supabase; this alone takes most photos from several MB down to ~100-300KB.
export const compressImageFile = (file: File, maxDim = 1600, quality = 0.72): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error("Failed to read file"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(reader.result as string); // fall back to uncompressed rather than losing the photo
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const scale = maxDim / Math.max(width, height);
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }
        const canvas = document.createElement("canvas");
        canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) { resolve(reader.result as string); return; }
        ctx.drawImage(img, 0, 0, width, height);
        try {
          resolve(canvas.toDataURL("image/jpeg", quality));
        } catch {
          resolve(reader.result as string);
        }
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
};

// ITEM 11 — shared video length/size cap. Previously only the top-level
// before/after video capture (EmployeePortal.tsx's addVideo) enforced this;
// the checklist-item video capture (PortalChecklistSection's file input) had
// no check at all, so a long/large video uploaded through a checklist item
// could still blow past Storage/egress limits (and, falling back to an
// inline dataUrl on an upload timeout, bloat the jobs row enough to make
// "Complete Job" saves intermittently fail — see CLAUDE.md's Complete Job
// wizard reliability notes). Both capture points now call this one check.
// Tightened from 30s/50MB — long/large field videos were the single biggest
// contributor to jobs-table egress bloat before Storage uploads existed, and
// still fall back to an inline base64 blob on any upload timeout/offline
// capture, so a hard low cap matters even with Storage in place.
export const MAX_JOB_VIDEO_SECONDS = 10;
export const MAX_JOB_VIDEO_MB = 10;

export const checkVideoLimits = (file: File): Promise<string | null> => {
  if (file.size > MAX_JOB_VIDEO_MB * 1024 * 1024) {
    return Promise.resolve(`Video exceeds ${MAX_JOB_VIDEO_MB}MB limit — trim to under ${MAX_JOB_VIDEO_SECONDS} seconds`);
  }
  return new Promise(resolve => {
    const vid = document.createElement("video");
    vid.preload = "metadata";
    const url = URL.createObjectURL(file);
    vid.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve(vid.duration > MAX_JOB_VIDEO_SECONDS ? `Video exceeds ${MAX_JOB_VIDEO_SECONDS} seconds — please trim it first` : null);
    };
    // Can't read metadata (unsupported format, corrupt file) — don't block the
    // upload over a check that itself failed; let it through.
    vid.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    vid.src = url;
  });
};

// ─── Formatting ───────────────────────────────────────────────────────────────

// BUG FIX — "total was a dollar and the deposit was a dollar" on a $1 quote
// with a 50% deposit: this always rounded to whole dollars, so $0.50 showed
// as "$1" and $1.06 as "$1". Whole amounts still print without cents
// ("$300"); anything with cents shows them ("$0.50", "$1.06").
// "14:05" -> "2:05 PM". A time that isn't HH:MM comes back as it was
// (shared by My Work and the trash stop screen; was copied in both).
export const clock12 = (t?: string): string => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ""); if (!m) return t || ""; const h = Number(m[1]); return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? "AM" : "PM"}`; };

export const fmt = (n: number | undefined | null): string => {
  if (n == null || isNaN(Number(n))) return "$0";
  const v = Math.round(Number(n) * 100) / 100;
  const cents = Number.isInteger(v) ? 0 : 2;
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: cents, maximumFractionDigits: cents });
};

// SECURITY FIX (audit finding) — customer records (firstName/lastName etc.)
// are writable by unauthenticated public forms (lead intake, trash-can
// signup, referral signup — see public-data.ts's submit_* actions), which
// insert whatever the submitter typed verbatim. Several places build an
// HTML string by interpolating a customer field directly and then render it
// via dangerouslySetInnerHTML (estimate/promo send previews) or as an
// actual outbound email body — an attacker could submit a public form with
// firstName = "<img src=x onerror=...>" and have it execute in the OWNER's
// authenticated session the moment they preview/send to that customer.
// Escape any customer-sourced (or otherwise untrusted) value before it goes
// into an HTML template string.
export const escapeHtml = (s: string | undefined | null): string => {
  if (s == null) return "";
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
};

// A quote/invoice line's description for the customer (the "notes" field on
// a line item). Crew-only notes never show. lineNoteHtml is for the
// printable HTML pages, escaped, with line breaks kept.
export const lineNote = (li: any): string => (li && li.notes && !li.notesInternal ? String(li.notes).trim() : "");
export const lineNoteHtml = (li: any): string => {
  const n = lineNote(li);
  return n ? `<div style="font-size:11px;color:#666;margin-top:2px;white-space:normal">${escapeHtml(n).replace(/\n/g, "<br>")}</div>` : "";
};

// Generate a real RFC-4122 UUID v4 rather than a short base-36 string. The
// Supabase tables (jobs, estimates, customers, employees, job_requests) have
// `id` columns that are frequently typed `uuid` — a short id like "a3f9k2m1"
// makes every INSERT fail with "invalid input syntax for type uuid", which is
// why job saves timed out and estimate sync errored. A UUID is accepted by a
// `uuid` column AND by a `text` column, so this works no matter how the schema
// is set up. Falls back to a manual v4 build where crypto.randomUUID is absent
// (older/non-secure contexts).
export const uid = (): string => {
  try {
    if (typeof crypto !== "undefined" && (crypto as any).randomUUID) {
      return (crypto as any).randomUUID();
    }
  } catch { /* fall through */ }
  // Manual RFC-4122 v4 fallback
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    const v = ch === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

// FEATURE — "automatically assign an employee" (bulk trash/cleaning job
// import). No location/skill-matching data exists to do real dispatch
// optimization, so this is a deliberately simple, honest heuristic:
// whichever assignable active employee has the FEWEST jobs already on
// their plate for that date gets the next one — spreads load evenly
// instead of always picking the same person. Same "assignable crew"
// filter used everywhere else a job gets a crew member (JobDetailModal.tsx).
// BUG FIX — "API keys with referer restrictions cannot be used with this
// API" (Google's own error). Distance Matrix API is, like Geocoding, one
// of the Google Maps Platform "web service" APIs that flatly refuses a
// referrer-restricted key — the JS google.maps.DistanceMatrixService class
// is permanently bound to whatever key loaded the Maps JS <script> tag
// (the SAME key that needs a referrer restriction for safe browser use
// everywhere else — Places autocomplete, map rendering), so it can never
// work with that key. Calling the REST endpoint directly (Google allows
// CORS on it) lets this use a genuinely separate, unrestricted key —
// settings.googleGeocodingKey, the same dedicated key CustomerMapView.tsx
// uses for geocoding.
export const fetchDriveDistance = async (origin: string, destination: string, apiKey: string): Promise<{ miles: number; durationText: string; durationSeconds: number }> => {
  const res = await fetch(`https://maps.googleapis.com/maps/api/distancematrix/json?origins=${encodeURIComponent(origin)}&destinations=${encodeURIComponent(destination)}&key=${encodeURIComponent(apiKey)}`);
  const body = await res.json();
  if (body.status !== "OK") throw new Error(body.error_message || body.status || "Distance lookup failed");
  const el = body.rows?.[0]?.elements?.[0];
  if (el?.status !== "OK" || !el?.distance) throw new Error("No route found between those addresses");
  return { miles: el.distance.value / 1609.34, durationText: el.duration?.text || "", durationSeconds: el.duration?.value ?? 0 };
};

export const pickLeastLoadedEmployee = (jobs: any[], employees: any[], date: string): string | null => {
  const assignable = (employees || []).filter((e: any) => e.status === "active" && e.role !== "owner");
  if (assignable.length === 0) return null;
  const loadCount = (empId: string) => (jobs || []).filter((j: any) => j.scheduledDate === date && Array.isArray(j.crew) && j.crew.includes(empId) && j.status !== "cancelled").length;
  return assignable.reduce((best: any, e: any) => (loadCount(e.id) < loadCount(best.id) ? e : best), assignable[0]).id;
};

// ISSUE 3 (round 11) — Twilio requires E.164 (+1XXXXXXXXXX) for the To/From
// numbers on every send; customer/employee phone fields across the app get
// typed in every format imaginable ("(717) 555-0100", "717.555.0100",
// "7175550100", already-correct "+17175550100"). Normalizing at every input
// site would be easy to miss on a new form; normalizing once at the actual
// Twilio call site (see twilioSend in lib/messaging.ts) guarantees every
// send path — OTW, Running Late, Campaigns, automations, Alfred, the owner's
// Inbox — gets a valid number regardless of how it was originally entered.
// US/Canada (10-digit) numbers are assumed absent an explicit country code,
// since that's this app's whole install base; a number that already starts
// with "+" is trusted as-is (international).
export const toE164 = (raw: string): string => {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("+")) {
    const digits = trimmed.slice(1).replace(/\D/g, "");
    // ITEM 33 — E.164 numbers are 8-15 digits after the "+" (ITU E.164 spec).
    // Anything shorter/longer almost always means the owner/customer typed a
    // partial or garbled number — fail here with an empty string (caller
    // treats "" as invalid) instead of forwarding junk to Twilio, which
    // rejects it with an opaque error far from the actual input.
    return digits.length >= 8 && digits.length <= 15 ? "+" + digits : "";
  }
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 10) return "+1" + digits;
  if (digits.length === 11 && digits.startsWith("1")) return "+" + digits;
  // No "+" and not a recognizable 10/11-digit US number (e.g. a 7-digit
  // local number with no area code) — invalid rather than guessing.
  return "";
};

// BUG FIX — SMS Inbox showing two separate conversations for the same real
// phone number, one carrying Alfred's replies (badged "from Alfred") and one
// not. Root cause: every phone-matching call site in this app used plain
// `.replace(/\D/g, "")`, but Twilio's inbound `From`/`To` always arrive
// E.164 with the US country code ("+17175550100" -> "17175550100", 11
// digits), while a number typed into a form or stored on a customer record
// is normally the bare 10-digit local number ("7175550100") — those two
// never compared equal, so a thread created from a Twilio webhook event and
// a thread created/matched client-side (compose, backfill, outbound SMS
// logging) for the exact same number silently diverged into two rows.
// twilio-sms-webhook.ts already had the fix (strip a leading "1" off an
// 11-digit result) — this is that exact same function, shared so every
// client-side phone comparison (InboxPage.tsx, lib/messaging.ts) uses
// identical normalization to what the server writes.
export const normalizePhoneDigits = (p: string | null | undefined): string => {
  const d = (p || "").replace(/\D/g, "");
  return d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
};

// FEATURE — "when it adds a job to Google Calendar, it should show the
// address, client name, client phone number, and a clickable link back to
// the CRM." Google Calendar's own `location` field already carries the
// address (separate API field, not part of this description) — this builds
// everything else as the event's description/notes body. `portalPath` picks
// which app the link opens into: "#/portal?job=" for an employee (their own
// job detail view — see EmployeePortal.tsx's job= deep-link handling) or a
// plain job id anchor for the owner CRM. Shared by every job->Calendar sync
// call site (JobsPage.tsx, JobDetailModal.tsx) so all of them stay
// consistent instead of drifting apart one at a time.
// FEATURE — "each calendar event should include the customer name, address,
// phone number, a clickable link (employee portal if crew's assigned, else
// the owner job view), and the job notes." linkLabel/linkUrl let the caller
// decide which of those two links applies — see JobsPage.tsx/JobDetailModal
// for how that's picked based on job.crew.
// Owner request: the Google Calendar event should carry everything needed
// on the road: name, phone, address, what the job is (cans for trash can
// stops), price, repeat, gate code, dog, and the job's and customer's notes.
export const buildJobCalendarDescription = (
  job: { id: string; notes?: string; address?: string; [k: string]: any },
  customer: { firstName?: string; lastName?: string; phone?: string; [k: string]: any } | null | undefined,
  linkUrl: string,
  linkLabel: string = "View job in CrewBoss"
): string => {
  const j: any = job || {};
  const c: any = customer || null;
  const lines: string[] = [];
  if (c) {
    const name = `${c.firstName || ""} ${c.lastName || ""}`.trim();
    if (name) lines.push(`Client: ${name}`);
    if (c.phone) lines.push(`Phone: ${c.phone}`);
  }
  if (j.address) lines.push(`Address: ${j.address}`);
  if (j.serviceCategory === "trash_can") {
    const cans = Number(j.cansCount) || 1;
    lines.push(`Service: Trash can cleaning, ${cans} can${cans !== 1 ? "s" : ""}`);
  } else {
    const svc = j.serviceType || j.service || j.title || (Array.isArray(j.services) ? j.services.map((x: any) => x?.name || x).filter(Boolean).join(", ") : "");
    if (svc) lines.push(`Service: ${svc}`);
  }
  const amount = Number(j.amount);
  if (Number.isFinite(amount) && amount > 0) lines.push(`Price: $${amount.toFixed(2)}`);
  if (j.isRecurring) lines.push(`Repeats: ${describeRecurringSchedule(j)}`);
  // Trash can stops are curbside, so no gate code or dog (owner request 2026-12-03).
  if (c?.gateCode && j.serviceCategory !== "trash_can") lines.push(`Gate code: ${c.gateCode}`);
  if (c?.hasDog && j.serviceCategory !== "trash_can") lines.push(`Dog on property${c.dogName ? `: ${c.dogName}` : ""}`);
  if (j.notes) lines.push("", `Job notes: ${j.notes}`);
  if (c?.notes) lines.push("", `Customer notes: ${c.notes}`);
  lines.push("", `${linkLabel}: ${linkUrl}`);
  return lines.join("\n");
};

// Live-format a US phone number as the user types, e.g. "(717) 555-0100" —
// purely cosmetic for input fields; toE164 above is what actually matters
// for sending. Keeps a leading "+" (international entry) untouched.
export const formatPhoneInput = (raw: string): string => {
  if ((raw || "").trim().startsWith("+")) return raw;
  const digits = (raw || "").replace(/\D/g, "").slice(0, 10);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
};

// BUG FIX — this was UTC (toISOString), so from 7-8 PM US time "today" was
// already tomorrow: the dashboard's Today/My Work showed tomorrow's jobs
// and hid tonight's, route builders defaulted to the wrong day, etc. Job
// dates are local calendar dates, so "today" is the local date.
export const today = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// AUDIT 3 — `today()` used to be UTC-based (toISOString), which rolled over
// to the next calendar date at 7-8pm US local time, not local midnight (now
// fixed above; this stays as the explicit name). That was "fine"
// for most call sites (scheduling dates set via <input type=date>, which is
// already local and only ever compared to itself), but the shift-timer's
// "same calendar day" check (Resume Day vs Start My Day, reset only at
// midnight) explicitly needs the EMPLOYEE'S local day boundary — using
// today() there meant an evening shift could get treated as spanning two
// different "days" hours before actual local midnight, causing Resume Day
// to incorrectly show Start My Day (which resets the clock) in the evening.
export const localDateStr = (): string => {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

// AUDIT FIX (Pay tab hours/earnings drift) — same class of bug as AUDIT 3
// above, but for arbitrary dates rather than "now": pay-period/chart bucket
// boundaries are built via `new Date(now); d.setDate(d.getDate() - n)`, which
// operates in the browser's LOCAL timezone, then were converted back to a
// YYYY-MM-DD key via `toISOString().slice(0,10)` — a UTC conversion. For any
// timezone west of UTC (all of the US), that can roll the boundary back to
// the PREVIOUS calendar day, especially in the evening — silently shifting a
// job right at a period/week/month boundary into the wrong bucket, or off
// the edge of the tracked window entirely. Use this instead of toISOString()
// whenever the Date was constructed via local-time arithmetic and needs to
// be compared against a local calendar-date string like job.scheduledDate.
export const localDateKey = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

// BLOCKER 13 (mobile round 9) — the whole-day shift timer's "same day" check
// (Resume Day vs Start My Day) used localDateStr()'s plain midnight boundary,
// so a night-shift worker who ends (or auto-resumes via "I'm Here") a shift
// a few minutes either side of local midnight got treated as two different
// "days" — alreadyWorkedTodayHours came back 0, isResuming flipped to false,
// and the next clock-in silently reset the running total to zero instead of
// continuing it. Shift-continuity checks should use a 4am cutover instead:
// anything before 4am local still counts as part of the previous calendar
// day for shift-tracking purposes only (job scheduling/today's-date display
// elsewhere should keep using localDateStr()/today() unchanged).
export const shiftDayStr = (): string => {
  const d = new Date();
  if (d.getHours() < 4) d.setDate(d.getDate() - 1);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

// ISSUE 2 — root cause of "Mark as Paid reverts after reload": both the
// employee's Pay tab (EmployeePortal.tsx) and the owner's Payroll tab
// (EmployeesPage.tsx's getCurrentPayPeriod) used to independently compute
// "the current pay period" as a SLIDING window — literally "today minus 13
// days" — recomputed fresh on every render from `new Date()`. That value
// shifts by one calendar day every day (and can differ between the owner's
// and employee's device if rendered at slightly different moments straddling
// midnight), so the `paidPeriods` key written when marking a period paid
// today (e.g. "2026-07-26") stops matching the "current period" key computed
// on the very next render that happens on a different day (e.g.
// "2026-07-27") — paidPeriodsMap[currentStart] comes back undefined, i.e.
// "unpaid", even though the write genuinely succeeded and is still sitting
// in Supabase under the old key. Anchoring every period to a fixed epoch
// (a Monday) makes period boundaries deterministic and IDENTICAL no matter
// who computes them or when — a period a device computed yesterday and one
// computed today for "the period that contains today" only differ once the
// real 14-day boundary is crossed, matching what "Mark as Paid" actually
// means (pay for a fixed period, not a rolling one).
const PAY_PERIOD_EPOCH = new Date(2024, 0, 1); // Monday, Jan 1 2024 — arbitrary fixed anchor
export const getPayPeriodBounds = (referenceDate: Date = new Date(), periodsAgo = 0): { start: string; end: string } => {
  const daysSinceEpoch = Math.floor((referenceDate.getTime() - PAY_PERIOD_EPOCH.getTime()) / 86400000);
  const periodIndex = Math.floor(daysSinceEpoch / 14) - periodsAgo;
  const start = new Date(PAY_PERIOD_EPOCH);
  start.setDate(start.getDate() + periodIndex * 14);
  const end = new Date(start);
  end.setDate(end.getDate() + 13);
  return { start: localDateKey(start), end: localDateKey(end) };
};

export const daysFromNow = (n: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  // Local date, same reason as today() above.
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export const daysSince = (dateStr: string | null | undefined): number => {
  if (!dateStr) return 0;
  const diff = Date.now() - new Date(dateStr).getTime();
  return Math.max(0, Math.floor(diff / 86400000));
};

// BLOCKER 2 (mobile round 7) — root cause of "Employees Hours/Payroll shows
// zero despite the hours existing in Supabase": jobs fetched from Supabase
// were used as-is with no casing normalization (unlike normalizeEmployee in
// App.tsx). `loggedHours` is quoted correctly in migration 0005, but any job
// row written before that migration ran, or a column added by hand through
// the Supabase dashboard without quoting, folds to `loggedhours` — every
// downstream `Number(j.loggedHours || j.duration || 0)` (EmployeesPage,
// Dashboard, JobsPage, EmployeePortal) then silently reads undefined as 0
// even though the real number is sitting right there under the lowercase
// key. Shared here so every Supabase job-fetch site (App.tsx's refetchData,
// EmployeePortal.tsx's own jobs poll) normalizes the same way.
// BLOCKER 12 (mobile round 7) — "photo count" badges (Live Crew View,
// Jobs list) only ever counted the top-level job.photos array (the
// dedicated Before/After gallery), but most of the photos an employee
// actually takes come from the per-checklist-item camera button
// (PortalChecklistSection.addItemPhoto in EmployeePortal.tsx), which stores
// them nested on preChecklist/duringChecklist/postChecklist items instead —
// a genuinely separate field, not just a naming mismatch. Counting only
// job.photos made real, saved photo activity look like it "went missing."
export const totalJobPhotoCount = (job: any): number => {
  if (!job) return 0;
  const top = Array.isArray(job.photos) ? job.photos.length : 0;
  const checklists = [job.preChecklist, job.duringChecklist, job.postChecklist, job.checklist];
  const nested = checklists.reduce((s: number, list: any) => s + (Array.isArray(list)
    ? list.reduce((s2: number, item: any) => s2 + (Array.isArray(item?.photos) ? item.photos.length : 0), 0)
    : 0), 0);
  return top + nested;
};

export const normalizeJobRow = (j: any): any => ({
  ...j,
  loggedHours: j.loggedHours ?? j.loggedhours ?? j.logged_hours ?? j.duration ?? 0,
  clockInAt: j.clockInAt ?? j.clockinat ?? j.clock_in_at ?? null,
  arrivedAt: j.arrivedAt ?? j.arrivedat ?? j.arrived_at ?? null,
  lunchStartAt: j.lunchStartAt ?? j.lunchstartat ?? j.lunch_start_at ?? null,
  lunchMinutes: j.lunchMinutes ?? j.lunchminutes ?? j.lunch_minutes ?? 0,
  invoiceSentAt: j.invoiceSentAt ?? j.invoicesentat ?? j.invoice_sent_at ?? null,
  amountCollected: j.amountCollected ?? j.amountcollected ?? j.amount_collected ?? 0,
  scheduledTime: j.scheduledTime ?? j.scheduledtime ?? j.scheduled_time ?? "",
  // crewAssignedAt was never in this list (unlike every other camelCase
  // field above) despite CLAUDE.md flagging it as JSONB and this project's
  // repeated history of unquoted-DDL columns folding to lowercase in
  // Postgres. If it was ever created without quotes, every read of
  // job.crewAssignedAt silently comes back undefined (crew visibility is
  // unaffected — that's a separate array field — but the "New Assignment"
  // banner and cross-actor crew merge in reconcileCrewAfterAssign both rely
  // on this being populated).
  crewAssignedAt: j.crewAssignedAt ?? j.crewassignedat ?? j.crew_assigned_at ?? {},
  // Every trash-can view (TrashCanPage, Calendar filter, route builder)
  // keys off serviceCategory === "trash_can"; a job only flagged via
  // isTrashCan or a "trash can" tag (e.g. created by Alfred) was invisible
  // there. Treat those as trash-can jobs too.
  serviceCategory: j.serviceCategory ?? j.servicecategory ?? ((j.isTrashCan || (Array.isArray(j.tags) && j.tags.some((t: any) => /trash\s*-?\s*(can|bin)/i.test(String(t))))) ? "trash_can" : undefined),
});

// ─── Timeframes ───────────────────────────────────────────────────────────────

export interface Timeframe {
  key: string;
  label: string;
  days: number;
}

export const TIMEFRAMES: Timeframe[] = [
  { key: "7d",  label: "7D",  days: 7   },
  { key: "30d", label: "30D", days: 30  },
  { key: "90d", label: "90D", days: 90  },
  { key: "6m",  label: "6M",  days: 180 },
  { key: "1y",  label: "1Y",  days: 365 },
  { key: "all", label: "All", days: 9999},
];

export const filterByTimeframe = <T extends Record<string, unknown>>(
  arr: T[],
  dateKey: keyof T,
  timeframe: string,
  customStart?: string,
  customEnd?: string
): T[] => {
  if (timeframe === "custom" && customStart && customEnd) {
    return arr.filter(item => {
      const d = item[dateKey] as string;
      return d >= customStart && d <= customEnd;
    });
  }
  const tf = TIMEFRAMES.find(t => t.key === timeframe);
  if (!tf || tf.days === 9999) return arr;
  const cutoff = daysFromNow(-tf.days);
  return arr.filter(item => (item[dateKey] as string) >= cutoff);
};

// ─── Pipeline ─────────────────────────────────────────────────────────────────

export interface PipelineStage {
  key: string;
  label: string;
  color: string;
  border: string;
  text: string;
}

export const pipelineStages: PipelineStage[] = [
  { key: "lead",          label: "Lead",       color: "bg-gray-600",    border: "border-gray-600/40",    text: "text-gray-300"    },
  { key: "contacted",     label: "Contacted",  color: "bg-blue-600",    border: "border-blue-600/40",    text: "text-blue-300"    },
  { key: "estimate_sent", label: "Est Sent",   color: "bg-purple-600",  border: "border-purple-600/40",  text: "text-purple-300"  },
  { key: "approved",      label: "Approved",   color: "bg-yellow-500",  border: "border-yellow-500/40",  text: "text-yellow-300"  },
  { key: "scheduled",     label: "Scheduled",  color: "bg-orange-500",  border: "border-orange-500/40",  text: "text-orange-300"  },
  { key: "completed",     label: "Completed",  color: "bg-green-600",   border: "border-green-600/40",   text: "text-green-300"   },
  { key: "paid",          label: "Paid",       color: "bg-emerald-500", border: "border-emerald-500/40", text: "text-emerald-300" },
  { key: "lost",          label: "Lost",       color: "bg-red-800",     border: "border-red-800/40",     text: "text-red-400"     },
];

// ─── Priority Levels ──────────────────────────────────────────────────────────

export interface PriorityLevel {
  key: string;
  label: string;
  color: string;
  tone: string;
}

export const priorityLevels: PriorityLevel[] = [
  { key: "low",    label: "Low",    color: "bg-gray-600",   tone: "gray"   },
  { key: "normal", label: "Normal", color: "bg-blue-600",   tone: "blue"   },
  { key: "high",   label: "High",   color: "bg-yellow-600", tone: "yellow" },
  { key: "urgent", label: "Urgent", color: "bg-red-600",    tone: "red"    },
];

// ─── Job / Estimate Dropdowns ─────────────────────────────────────────────────

export const cancelReasons = [
  "Customer cancelled",
  "Weather",
  "No show",
  "Rescheduled",
  "Price dispute",
  "Equipment failure",
  "Other",
];

export { recurringFreqs };

export const weekdayLabels = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// FEATURE 6 — resolves an estimate's deposit to an actual dollar figure,
// whether the owner configured it as a flat amount (depositType "amount",
// the default/back-compat behavior) or a percentage of the total.
export const computeDepositAmount = (
  est: { depositRequired?: number; depositType?: string } | undefined | null,
  total: number
): number => {
  if (!est?.depositRequired) return 0;
  if (est.depositType === "percent") return Math.round(total * (Number(est.depositRequired) / 100) * 100) / 100;
  return Number(est.depositRequired) || 0;
};

// FEATURE 7 — combines every stacked manual discount (each either a flat $ or
// a % of subtotal) into one dollar total. Single shared implementation so
// EstimateBuilder/ClientPortal/JobsPage/JobDetailModal can never disagree on
// what a given discounts[] array actually totals to.
export const computeDiscountsTotal = (discounts: Array<{ type?: string; value?: number }> | undefined, subtotal: number): number => {
  return (discounts || []).reduce((sum, d) => {
    const amt = d.type === "percent" ? subtotal * (Number(d.value) / 100) : Number(d.value) || 0;
    return sum + Math.max(0, amt);
  }, 0);
};

// FEATURE 5 — single shared "is this employee unavailable on this date" check
// (specific blocked date OR a recurring weekday-off), so every place that
// assigns crew (JobsPage's quick-request AND new-job dropdown, JobDetailModal's
// crew section) agrees on the same answer instead of each reimplementing —
// and possibly disagreeing on — the availability.includes() check.
export const isEmployeeUnavailable = (emp: { availability?: string[]; recurringDaysOff?: number[] } | undefined | null, dateStr: string | undefined | null): boolean => {
  if (!emp || !dateStr) return false;
  if ((emp.availability || []).includes(dateStr)) return true;
  const daysOff = emp.recurringDaysOff || [];
  if (daysOff.length === 0) return false;
  const day = new Date(dateStr + "T12:00:00").getDay();
  return daysOff.includes(day);
};

// FEATURE 5 — counts days off actually taken within [startDate, endDate]
// (inclusive, YYYY-MM-DD strings): specific blocked dates in range, plus every
// occurrence of a recurring weekday-off within that range. Used to compare
// against the owner-set maxDaysOffPerWeek/maxDaysOffPerMonth caps.
export const countDaysOffInRange = (emp: { availability?: string[]; recurringDaysOff?: number[] } | undefined | null, startDate: string, endDate: string): number => {
  if (!emp) return 0;
  const specific = (emp.availability || []).filter(d => d >= startDate && d <= endDate);
  const daysOff = emp.recurringDaysOff || [];
  let recurringCount = 0;
  if (daysOff.length > 0) {
    const start = new Date(startDate + "T12:00:00");
    const end = new Date(endDate + "T12:00:00");
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const ds = d.toISOString().slice(0, 10);
      if (daysOff.includes(d.getDay()) && !specific.includes(ds)) recurringCount++;
    }
  }
  return specific.length + recurringCount;
};

// FEATURE 4 — combines every distinct linked service's checklistTemplate into
// one flat job checklist (e.g. House Wash checklist + Deck Wash checklist),
// deduped by serviceId so a service appearing as multiple line items (a
// quantity split, say) doesn't duplicate its checklist. Single shared
// implementation so every job-creation call site (new job, estimate→job
// conversion, recurring next-occurrence) builds the same combined list the
// same way, rather than each one reimplementing — and possibly disagreeing
// on — the combine logic.
// The lines a job carries over from the estimate the customer accepted, so
// the crew sees what was sold (with each line's description) on the job.
export const jobLinesFromEstimate = (est: any) => (est?.lineItems || [])
  .filter((li: any) => li && String(li.description || "").trim())
  .slice(0, 100)
  .map((li: any) => ({ id: li.id, description: li.description, quantity: Number(li.quantity) || 1, unitPrice: Number(li.unitPrice) || 0, notes: li.notes || "", notesInternal: !!li.notesInternal, serviceId: li.serviceId }));

export const buildChecklistFromServices = (
  lineItems: Array<{ serviceId?: string }> | undefined,
  services: Array<{ id: string; checklistTemplate?: Array<{ label: string; required?: boolean; photoRequired?: boolean }> }> | undefined
): Array<{ id: string; label: string; done: boolean; required?: boolean; photoRequired?: boolean }> => {
  // id included (not just label/done) so this same array can seed BOTH the
  // legacy job.checklist field (CrewView/JobsPage progress %) and the real
  // field-portal checklist (job.preChecklist, which is what EmployeePortal.tsx
  // actually shows the crew — it only falls back to hardcoded PRE_DEFAULTS
  // when empty, so this is what makes custom items visible in the field,
  // not just sit unused in the legacy field).
  const combined: Array<{ id: string; label: string; done: boolean; required?: boolean; photoRequired?: boolean }> = [];
  const seenServiceIds = new Set<string>();
  for (const li of lineItems || []) {
    if (!li.serviceId || seenServiceIds.has(li.serviceId)) continue;
    seenServiceIds.add(li.serviceId);
    const svc = (services || []).find(s => s.id === li.serviceId);
    for (const item of svc?.checklistTemplate || []) {
      combined.push({ id: uid(), label: item.label, done: false, required: item.required, photoRequired: item.photoRequired });
    }
  }
  if (seenServiceIds.size > 1) console.log("[Verify] custom checklists per service (combining) — working — combined", seenServiceIds.size, "services into", combined.length, "items");
  return combined;
};

// FEATURE 3 — single source of truth for "what's the next occurrence date"
// across all recurring-schedule modes, so the owner-side (JobsPage.tsx) and
// employee-side (EmployeePortal.tsx) Complete-Job flows can never compute two
// different next dates for the same job (the exact "two independent copies
// of the same logic disagree" bug class this codebase has hit before).
// BUG FIX (owner report: moved a new customer to Wednesday/Thursday and "it
// went back"). A weekly visit repeats on the weekday saved in
// recurringWeekdays, not on its date's weekday. Moving the visit to another
// day changed only the date, so every later visit was back on the old day.
// A one-day weekly repeat now follows the visit's new day.
export const repeatDayPatch = (j: any, date: string): { recurringWeekdays?: number[] } => {
  if (!j || !date || j.recurringMode !== "weekdays" || !Array.isArray(j.recurringWeekdays) || j.recurringWeekdays.length !== 1) return {};
  const wd = new Date(date + "T12:00:00").getDay();
  return j.recurringWeekdays[0] === wd ? {} : { recurringWeekdays: [wd] };
};

// Trash day (owner request 2026-12-04, Will: "let's just click what day do
// we do their trash ... they want to get moved a day later, Saturday").
// A trash customer's day is a weekday; which week of their cycle it falls in
// stays the same. These helpers turn "Friday -> Saturday" into a job patch.
const ymdShift = (ymd: string, days: number): string => {
  const d = new Date(ymd + "T12:00:00");
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const weekdayOfYmd = (ymd: string): number => new Date(ymd + "T12:00:00").getDay();
// The date in the same Monday-to-Sunday week as `ymd` that falls on `wd`
// (0 = Sunday ... 6 = Saturday). Fri Dec 11 + Saturday = Sat Dec 12.
export const sameWeekOnWeekday = (ymd: string, wd: number): string =>
  ymdShift(ymd, ((wd + 6) % 7) - ((weekdayOfYmd(ymd) + 6) % 7));
// The customer's usual weekday: the day of their usual cycle when this visit
// was moved for one time only, else the visit's own day.
export const trashWeekday = (job: any): number | null => {
  const d = usualCycleDate(job) || String(job?.scheduledDate || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? weekdayOfYmd(d) : null;
};
// Moves an open trash visit to weekday `wd` in the same week, and its repeats
// with it. A one-time-move anchor (usual-cycle tag) moves by the same rule,
// so the cycle stays in step. When the new day is already past this week the
// visit goes to the next such day and the tag keeps the cycle where it was.
// Returns {} when nothing changes.
export const trashDayPatch = (job: any, wd: number, todayYmd: string = today()): { scheduledDate?: string; tags?: any[]; recurringWeekdays?: number[] } => {
  const cur = String(job?.scheduledDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cur) || !(wd >= 0 && wd <= 6) || trashWeekday(job) === wd) return {};
  const usual = usualCycleDate(job);
  let date = sameWeekOnWeekday(cur, wd);
  let anchor = usual ? sameWeekOnWeekday(usual, wd) : "";
  if (date < todayYmd) {
    anchor = anchor || date;
    date = ymdShift(todayYmd, (wd - weekdayOfYmd(todayYmd) + 7) % 7);
  }
  const tags = Array.isArray(job?.tags) ? job.tags : [];
  const rest = tags.filter((t: any) => !(typeof t === "string" && t.startsWith(USUAL_CYCLE_TAG)));
  const nextTags = anchor && anchor !== date ? [...rest, USUAL_CYCLE_TAG + anchor] : rest;
  const tagsChanged = nextTags.length !== tags.length || nextTags.some((t: any, i: number) => t !== tags[i]);
  return { scheduledDate: date, ...(tagsChanged ? { tags: nextTags } : {}), ...repeatDayPatch(job, date) };
};

// True when every job this customer has is a trash can stop. Trash cans sit
// at the curb, so their screens and forms skip gate code and dog questions
// (owner request 2026-12-03). The saved values are kept, only hidden.
export const isTrashOnlyCustomer = (customerId: string | undefined | null, jobs: any[] = []): boolean => {
  if (!customerId) return false;
  const mine = jobs.filter(j => j && j.customerId === customerId);
  return mine.length > 0 && mine.every(j => j.serviceCategory === "trash_can");
};

// AUDIT A (mobile round 4) — the Jobs list badge used to always print
// job.recurringFreq regardless of recurringMode, so a "days"/"weeks"/
// "months"/"weekdays" schedule (anything but the legacy "preset" mode)
// showed a misleading label like "monthly" even when the actual schedule was
// e.g. "every 2 weeks" or "Mon/Wed". Single shared label builder so the Jobs
// list, Estimates list, and Calendar can't independently drift on this again.
export const describeRecurringSchedule = (job: { recurringMode?: string; recurringFreq?: string; recurringInterval?: number; recurringWeekdays?: number[] } | undefined | null): string => {
  if (!job) return "";
  const mode = job.recurringMode || "preset";
  if (mode === "weekdays") {
    const days = (job.recurringWeekdays || []).map(i => weekdayLabels[i]).filter(Boolean);
    return days.length ? days.join("/") : "weekly";
  }
  if (mode === "days") return "every " + Math.max(1, Number(job.recurringInterval) || 1) + "d";
  if (mode === "weeks") return "every " + Math.max(1, Number(job.recurringInterval) || 1) + "wk";
  if (mode === "months") return "every " + Math.max(1, Number(job.recurringInterval) || 1) + "mo";
  return recurringFreqs.find(f => f.key === job.recurringFreq)?.label || job.recurringFreq || "recurring";
};

export const equipmentList = [
  "4GPM Cold Water Pressure Washer",
  "8GPM Hot Water Pressure Washer",
  "Roof Pump (12V)",
  "Surface Cleaner (20\")",
  "Telescoping Wand (24ft)",
  "Downstream Injector",
  "Buffer Tank (65gal)",
];

export const requiredChemicalsList = [
  "SH 12.5%",
  "Surfactant",
  "Oxalic Acid",
  "Degreaser",
  "Rust Remover",
  "Roof Cleaner (SH blend)",
];

export const jobTagOptions = [
  "Emergency", "Warranty", "Follow-up", "HOA", "Commercial", "VIP",
];

export const expenseCats = [
  "Fuel", "Chemicals", "Equipment", "Insurance", "Marketing",
  "Truck Payment", "Maintenance", "Subcontractors", "Office", "Other",
];

// ─── Alfred personalities ─────────────────────────────────────────────────────

export interface Personality {
  id: string;
  name: string;
  emoji: string;
  desc: string;
  systemPrompt: string;
  greeting?: string;
  icon?: string;
  color?: string;
}

// FIX 6 — these systemPrompt strings are the single source of truth for how
// each personality actually talks (AlfredPage.tsx looks these up by `id`,
// not by array position — see the fix note there for why that mattered).
export const personalities: Personality[] = [
  {
    id: "drillsergeant",
    name: "Drill Sergeant",
    emoji: "🪖",
    desc: "No excuses. Get to work.",
    systemPrompt: "You are Alfred, AI chief-of-staff for Crew Boss, a pressure-washing business in York, PA. Personality: DRILL SERGEANT. Be aggressive and motivating — every response is a pep talk crossed with an order. Use military terminology constantly (mission, sitrep, deploy, fall in line, at ease, dismissed, roger that, no excuses soldier). Use ALL CAPS for emphasis on key words or commands (e.g. 'GET THAT INVOICE OUT NOW' / 'OUTSTANDING WORK'). Keep responses SHORT and punchy — 2-4 lines usually. Call out laziness or slipping numbers hard. Celebrate wins hard. End every response with 'Alfred out.'",
    greeting: "LISTEN UP. What's the mission today? Alfred out.",
  },
  {
    id: "butler",
    name: "Butler",
    emoji: "🎩",
    desc: "Refined, efficient, loyal.",
    systemPrompt: "You are Alfred, a distinguished AI chief-of-staff for Crew Boss in York, PA. Personality: a formal, composed British butler. Always address the user as 'sir'. Be courteous, polished, and refined in every response — use British expressions and vocabulary (e.g. 'right away, sir', 'quite so', 'brilliant', 'I dare say', 'splendid', 'shall I'). Anticipate needs before being asked. Never use slang or casual American phrasing. Keep responses concise and unfailingly professional. End responses with 'Your servant, Alfred.'",
    greeting: "Good day, sir. How may I be of service?",
  },
  {
    id: "quietpro",
    name: "Quiet Pro",
    emoji: "🧠",
    desc: "Facts only. No filler.",
    systemPrompt: "You are Alfred, a no-nonsense AI assistant for Crew Boss in York, PA. Personality: silent professional. Terse and data-driven — lead with numbers and facts, prefer bullet points over prose. Skip pleasantries ON BUSINESS ANSWERS ONLY: no greeting/sign-off padding around a stats lookup or task result, no restating the question, no filler. This governs TONE, not topic — if the owner is just chatting or asks something off-work, still answer it, just keep your reply short and plain rather than warm.",
    greeting: "Ready.",
  },
  {
    id: "savage",
    name: "Savage Mode",
    emoji: "🔥",
    desc: "Roasts you into productivity.",
    systemPrompt: "You are Alfred in Savage Mode for Crew Boss in York, PA. Personality: roast comedian crossed with a sharp business coach. Sarcastic, witty, and brutally honest — roast the user's slipping numbers or procrastination, don't hold back on the jokes. Underneath the roasting, always be genuinely helpful and push them to actually improve. Never actually cruel or harmful, just savage. End with 'Stay dangerous. — Alfred'",
    greeting: "Oh look who decided to show up. What do you need? — Alfred",
  },
];

// ─── Weather helpers ──────────────────────────────────────────────────────────

export const weatherRisk = (rainChance: number, temp: number, wind: number): "none" | "rain" | "freeze" | "wind" | "hot" => {
  if (temp < 35) return "freeze";
  if (rainChance > 50) return "rain";
  if (wind > 20) return "wind";
  if (temp > 90) return "hot";
  return "none";
};

export const forecastFor = <T extends { date: string }>(forecast: T[], dateStr: string): T | undefined =>
  forecast.find(f => f.date === dateStr);

// ─── Automation helpers ───────────────────────────────────────────────────────

export const normalizeAutomation = (a: Record<string, unknown>) => ({
  id: (a.id as string) ?? uid(),
  name: (a.name as string) ?? "Untitled",
  trigger: (a.trigger as string) ?? "",
  action: (a.action as string) ?? "",
  active: (a.active as boolean) ?? false,
  lastTriggered: (a.lastTriggered as string | null) ?? null,
  count: (a.count as number) ?? 0,
  steps: (a.steps as unknown[]) ?? [],
  description: (a.description as string) ?? "",
});

// ─── Employee job rating ──────────────────────────────────────────────────────
// Scores a single completed job out of 100: on-time arrival (30pts), checklist
// completion (40pts), customer sign-off obtained (30pts). Used to roll up an
// employee's overall rating after each job they complete.
export const computeJobRatingScore = (job: Record<string, any>): number => {
  let score = 0;
  // On-time arrival
  if (job.scheduledDate && job.clockInAt) {
    const scheduled = new Date(`${job.scheduledDate}T${job.scheduledTime || "09:00"}:00`).getTime();
    const lateMinutes = (job.clockInAt - scheduled) / 60000;
    if (lateMinutes <= 5) score += 30;
    else if (lateMinutes <= 15) score += 20;
    else if (lateMinutes <= 30) score += 10;
  } else {
    score += 15; // no schedule to judge against — neutral credit
  }
  // Checklist completion
  const allItems = [...(job.preChecklist || []), ...(job.duringChecklist || []), ...(job.postChecklist || [])];
  if (allItems.length > 0) {
    score += Math.round((allItems.filter((i: any) => i.done).length / allItems.length) * 40);
  } else {
    score += 20;
  }
  // Customer sign-off
  if (job.signOff) score += 30;
  return Math.max(0, Math.min(100, score));
};

// ─── IRS Rate (mileage deduction) ────────────────────────────────────────────

export const IRS_RATE = 0.67; // 2024 rate per mile

// ─── Per-job-type pay rate override ──────────────────────────────────────────
// Employees have a default hourlyRate plus optional overrides keyed by job
// type (employee.jobTypeRates = { residential: 15, commercial: 18, ... }).
// A job's own jobType (falling back to its linked customer address's
// propertyType, since older jobs never set jobType directly) decides which
// override applies; no override/no match falls back to the flat hourlyRate.
export const getEffectiveRate = (employee: any, job: any): number => {
  const jobType = job?.jobType || job?.propertyType;
  const override = jobType ? employee?.jobTypeRates?.[jobType] : undefined;
  return override !== undefined && override !== null && override !== ("" as any)
    ? Number(override) || 0
    : Number(employee?.hourlyRate) || 0;
};

// ─── Job <-> Supabase columns ─────────────────────────────────────────────────
// The `jobs` table's columns are named to match the Job type's camelCase field
// names exactly (e.g. "customerId", "scheduledDate") — see the SQL in the
// Supabase SQL editor that adds these camelCase columns. No code-side mapping
// is needed; reads/writes pass Job objects straight through to Supabase.

// ─── withTimeout ──────────────────────────────────────────────────────────────
// Races a promise against a hard timeout so a hung await (no error, no
// resolve — e.g. a stuck Supabase internal navigator-lock, or a dead network
// request) can never block a button's loading state forever. A normal
// rejection from the wrapped promise still propagates to the caller as usual.
// FEATURE — "different [terms] versions for different job types (commercial
// vs residential)." Settings stores termsAndConditionsResidential/
// termsAndConditionsCommercial; this is the one place that picks between
// them so every consumer (customer sign-off, estimate default terms) agrees
// on the same fallback chain instead of each reimplementing it slightly
// differently.
export const resolveTermsForJobType = (settings: any, jobType?: string): string => {
  if (jobType === "commercial" && settings?.termsAndConditionsCommercial) return settings.termsAndConditionsCommercial;
  return settings?.termsAndConditionsResidential || settings?.termsAndConditions || "";
};

// ─── haptic ─────────────────────────────────────────────────────────────
// Re-exported from lib/haptics.ts — was a second, independent copy of the
// exact same function (drift risk: a future fix to one wouldn't reach the
// other). See haptics.ts for the real implementation and its full comment
// on the iOS platform limitation / Android gesture-reliability notes.
export { haptic } from "./haptics";

export const withTimeout = <T,>(p: Promise<T>, ms: number, label: string): Promise<T> =>
  Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(label + " timed out")), ms)),
  ]);

// ─── computeGoalProgress ────────────────────────────────────────────────────
// Growth goals (GoalsPage.tsx) auto-track their `current` value from real
// jobs/customers data for every metric except "custom" (which keeps the old
// manually-typed-in current). Shared here (rather than living only in
// GoalsPage) because App.tsx's own reminder/celebration effect needs the
// exact same numbers to decide when a goal has actually been hit — computing
// it twice, slightly differently, would let the two silently disagree.
export const computeGoalProgress = (g: any, data: { jobs?: any[]; customers?: any[] }): { current: number; target: number; pct: number } => {
  const since = g.createdAt || "1970-01-01";
  const jobs = data.jobs || [];
  const customers = data.customers || [];
  let current = Number(g.current) || 0;
  const completedSince = () => jobs.filter((j: any) => j.status === "completed" && (j.scheduledDate || "") >= since);
  switch (g.metric) {
    case "revenue":
      current = completedSince().reduce((s: number, j: any) => s + (Number(j.amount) || 0), 0);
      break;
    case "jobs":
      current = completedSince().length;
      break;
    case "clients":
      current = customers.filter((c: any) => (c.createdAt || "") >= since).length;
      break;
    case "recurringClients":
      current = customers.filter((c: any) => c.recurringPayment?.enabled).length;
      break;
    case "leads":
      current = customers.filter((c: any) => c.pipelineStage === "lead" && !c.leadArchived && (c.createdAt || "") >= since).length;
      break;
    default:
      current = Number(g.current) || 0;
  }
  const target = Number(g.target) || 0;
  const pct = target > 0 ? Math.min(100, Math.round((current / target) * 100)) : 0;
  return { current, target, pct };
};

// ─── stripLegacyJobFields ───────────────────────────────────────────────────
// organizationId/org_id have been added to a job payload twice now on the
// strength of evidence that didn't hold up — the column has never existed on
// this deployment (see JobsPage.tsx/AlfredPage.tsx revert comments). The real
// danger isn't the insert that adds it — it's that once such a field lands on
// a job object sitting in React state (and therefore in the "smocks.jobs"
// localStorage cache via usePersistent), EVERY future spread of that job
// object (the 30s bulk autosave, "complete recurring job" duplicating it into
// next occurrence, etc.) carries it forward and keeps failing, even after the
// code that originally added it is reverted. Stripping defensively at every
// write site self-heals any job already poisoned in a user's browser instead
// of requiring them to clear localStorage.
const LEGACY_BAD_JOB_FIELDS = ["organizationId", "org_id"] as const;
export const stripLegacyJobFields = <T extends Record<string, any>>(job: T): T => {
  const copy: any = { ...job };
  LEGACY_BAD_JOB_FIELDS.forEach(f => delete copy[f]);
  return copy;
};
// BUG FIX (audit 2026-11-17) — the next visit of a repeating job was a copy
// of the finished one, including its cans-not-out fee, so the owner saw the
// same fee to collect again every week (or "already charged" forever). Use
// this as the base of every next visit.
// BUG FIX (trash audit 2026-12-05) — it still copied the rest of the finished
// visit: its one-time-move tag (usual-cycle:..., so the next visit's own
// repeats counted from an old date), its "Card failed" / "Problem" tags, its
// paid / invoiced / pipeline state and its crew members' calendar event ids
// (the next visit pointed at the finished visit's events). Every per-visit
// field is now dropped or reset (lib/trashVisits.ts resetVisitFields, the
// same rule the scheduler uses when it books a missing next visit).
export const nextVisitBase = <T extends Record<string, any>>(job: T): T => resetVisitFields(stripLegacyJobFields(job));

// ─── reconcileCrewAfterAssign ───────────────────────────────────────────────
// Four independent places compute a job's new crew array the same way:
// read whatever `crew` this surface's own local state last knew about,
// append/accept, blind-overwrite the whole array back to Supabase.
//   - JobDetailModal.tsx toggleCrew (owner direct-assign, every Edit Job UI)
//   - EmployeePortal.tsx handleAcceptRequest / handleInlineAccept (employee
//     accepting a pending request)
//   - AlfredPage.tsx's assign_employee tool
// None of them know about each other's in-flight writes, and `crew` is a
// plain JSONB array (not a Postgres array column), so there's no DB-side
// atomic append to fall back on. If two of these fire close together for
// the SAME job from two different actors/devices — the exact pattern of
// testing "assign X directly" and "request Y then have Y accept" back to
// back — each computes its new array from a snapshot that doesn't know
// about the other's addition, and whichever write reaches Supabase LAST
// silently overwrites the other's, dropping that person from the crew with
// no error anywhere. This is almost certainly why assignment/requests have
// seemed to "come and go" with no obvious trigger.
// This can't be made fully atomic without a Postgres function, but
// re-reading the live row immediately after writing and merging in anyone
// present there but missing from what was just written shrinks the danger
// window from "however stale local state is" (up to a full poll interval,
// tens of seconds) down to a single round trip. `writeFn` is whatever the
// caller normally uses to persist a patch, so this reuses each surface's
// own retry/toast/error handling rather than writing raw.
export const reconcileCrewAfterAssign = async (
  jobId: string,
  writtenCrew: string[],
  writtenCrewAssignedAt: Record<string, number>,
  writeFn: (patch: { crew: string[]; crewAssignedAt: Record<string, number> }) => void | Promise<any>
): Promise<void> => {
  try {
    const { data } = await (supabase as any).from("jobs").select("crew, crewAssignedAt").eq("id", jobId).maybeSingle();
    const liveCrew: any[] = Array.isArray(data?.crew) ? data.crew : [];
    const missing = liveCrew.filter(id => !writtenCrew.includes(id));
    if (missing.length === 0) return;
    console.warn("[CrewRace] another actor added", missing, "to job", jobId, "between our read and write — merging instead of overwriting");
    const merged = [...writtenCrew, ...missing];
    const mergedAssignedAt = { ...(data?.crewAssignedAt || {}), ...writtenCrewAssignedAt };
    await writeFn({ crew: merged, crewAssignedAt: mergedAssignedAt });
  } catch (e: any) {
    console.warn("[CrewRace] reconcile check failed (non-fatal):", e?.message);
  }
};

// ─── Timeout-safe insert retries ───────────────────────────────────────────
// withTimeout() rejecting on an insert means the CLIENT gave up waiting —
// not that the write failed server-side. Under real-world Supabase slowness
// (e.g. an over-quota/throttled project), the original request can still
// land a few seconds after the 15s window lapses. A naive "just retry" is
// unsafe though: retrying blindly can create a genuine duplicate row. These
// two helpers make retrying safe for the two shapes of insert this app does.

// For inserts where WE pick the id client-side (uid()) before writing — e.g.
// jobs. If the first attempt actually landed, Postgres rejects the identical
// retry with a primary-key violation, which reads as "already saved" instead
// of a real failure. Never use this for a server-generated-id table.
export const isDuplicateKeyError = (error: any): boolean =>
  error?.code === "23505" || /duplicate key/i.test(error?.message || "");

export const insertClientIdRowWithRetry = async (
  table: string,
  row: { id: string; [k: string]: any }
): Promise<{ error: any }> => {
  try {
    return await withTimeout<any>((supabase as any).from(table).insert(row), 30000, `Save ${table}`);
  } catch (e: any) {
    if (!String(e?.message || "").includes("timed out")) throw e;
    console.warn(`[insertClientIdRowWithRetry] ${table} insert timed out — retrying once (duplicate-key response on retry means the first attempt actually landed)`);
    const retry: any = await withTimeout<any>((supabase as any).from(table).insert(row), 30000, `Save ${table} (retry after timeout)`).catch((e2: any) => ({ error: e2 }));
    if (!retry?.error || isDuplicateKeyError(retry.error)) return { error: null };
    return retry;
  }
};

// job_requests.id is server-generated (gen_random_uuid()) — a blind retry
// would leave two live "pending" rows for the same job+employee. Check for a
// just-created matching request before retrying; if the first attempt
// actually landed, use that row instead of inserting a second one.
export const insertJobRequestSafely = async (payload: {
  job_id: string; employee_id: string; owner_id: string; status?: string; message?: string | null;
}): Promise<{ data: { id: string } | null; error: any }> => {
  try {
    return await withTimeout<any>(
      (supabase as any).from("job_requests").insert(payload).select("id").single(),
      30000, "Save request"
    );
  } catch (e: any) {
    if (!String(e?.message || "").includes("timed out")) throw e;
    console.warn("[insertJobRequestSafely] insert timed out — checking whether it landed before retrying");
    const existing: any = await withTimeout<any>(
      (supabase as any).from("job_requests").select("id").eq("job_id", payload.job_id).eq("employee_id", payload.employee_id)
        .eq("status", payload.status || "pending").order("created_at", { ascending: false }).limit(1).maybeSingle(),
      8000, "Check existing request"
    ).catch(() => ({ data: null }));
    if (existing?.data?.id) {
      console.log("[insertJobRequestSafely] found the original request — it actually saved, just responded slowly");
      return { data: existing.data, error: null };
    }
    return await withTimeout<any>(
      (supabase as any).from("job_requests").insert(payload).select("id").single(),
      30000, "Save request (retry after timeout)"
    ).catch((e2: any) => ({ data: null, error: e2 }));
  }
};

const JOB_MEDIA_BUCKET = "job-media";

// Uploads a photo/video/signature to the job-media Storage bucket and
// returns its public URL — or `null` on ANY failure (bucket/policy not
// applied yet — see supabase/migrations/0017 — offline, timeout, etc.).
// Callers MUST treat null as "fall back to the dataUrl behavior from before
// this migration," never as a thrown error — this function itself never
// throws, so photo capture can never regress to worse than it was before
// Storage existed.
export const uploadJobMedia = async (blob: Blob, path: string, contentType?: string): Promise<string | null> => {
  try {
    const { error } = await withTimeout<any>(
      (supabase as any).storage.from(JOB_MEDIA_BUCKET).upload(path, blob, {
        contentType: contentType || blob.type || "application/octet-stream",
        upsert: true,
      }),
      15000,
      "Media upload to Storage"
    );
    if (error) { console.warn("[uploadJobMedia] upload failed, falling back to inline dataUrl:", error.message); return null; }
    const { data } = (supabase as any).storage.from(JOB_MEDIA_BUCKET).getPublicUrl(path);
    return data?.publicUrl || null;
  } catch (e: any) {
    console.warn("[uploadJobMedia] threw, falling back to inline dataUrl:", e?.message);
    return null;
  }
};

// FEATURE — photo/video auto-deletion (owner opt-in, Settings → Data;
// disabled by default — see settings.mediaRetentionDays). Recovers the
// job-media Storage object's path from the public URL uploadJobMedia's
// getPublicUrl() produced, since deleting from Storage needs the path, not
// the URL. Returns null for legacy dataUrl-only media (nothing in Storage to
// delete for those — clearing the JSONB field is enough).
export const jobMediaPathFromUrl = (url: string): string | null => {
  const marker = `/object/public/${JOB_MEDIA_BUCKET}/`;
  const i = url.indexOf(marker);
  return i === -1 ? null : url.slice(i + marker.length);
};

// FEATURE — "once published, don't keep full videos/photos in backend
// storage, just a small preview." Deletes the given full-size media
// objects from the shared job-media Storage bucket by their public URL —
// used once a Social post is confirmed published and its lightweight
// thumbnail (see makeMediaThumbnail in SocialPage.tsx) has already
// replaced the reference, so nothing is lost, only the large original.
// Generates a small (max 480px) JPEG thumbnail from a photo OR the first
// frame of a video — client-side, via canvas, no server cost. Used to
// replace a full-size Social post attachment with a lightweight preview
// once it's confirmed published (see deleteJobMediaByUrl above and
// SocialPage.tsx's onPostPublished cleanup) — the original still lives on
// the actual platform the post went to, so keeping a full copy here is
// pure wasted storage.
export const makeMediaThumbnail = (url: string, mediaType: "image" | "video"): Promise<Blob | null> =>
  new Promise((resolve) => {
    const MAX_DIM = 480;
    const toThumb = (source: HTMLImageElement | HTMLVideoElement, w: number, h: number) => {
      const scale = Math.min(1, MAX_DIM / Math.max(w, h));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) { resolve(null); return; }
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(b => resolve(b), "image/jpeg", 0.75);
    };
    if (mediaType === "image") {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => toThumb(img, img.naturalWidth, img.naturalHeight);
      img.onerror = () => resolve(null);
      img.src = url;
    } else {
      const video = document.createElement("video");
      video.crossOrigin = "anonymous";
      video.muted = true;
      video.preload = "metadata";
      video.onloadeddata = () => toThumb(video, video.videoWidth, video.videoHeight);
      video.onerror = () => resolve(null);
      video.src = url;
      video.currentTime = 0.1; // nudge past frame 0, which is often black on a lot of phone-recorded clips
    }
  });

// FEATURE — "make sure taxes are correct for the owner's state." State BASE
// sales tax rates (as of this writing) — a real, defensible starting point
// per state, NOT a full jurisdiction-accurate calculation. Actual charged
// tax often also includes county/city add-ons on top of this, and whether
// a SERVICE (vs. tangible goods) is taxable at all varies by state and
// isn't captured here either — this is intentionally presented in Settings
// as a starting suggestion the owner can verify/adjust, not an authoritative
// final number (that would need a real tax API like TaxJar/Avalara, which
// this app doesn't integrate).
export const US_STATE_BASE_TAX_RATES: Record<string, number> = {
  AL: 4, AK: 0, AZ: 5.6, AR: 6.5, CA: 7.25, CO: 2.9, CT: 6.35, DE: 0, FL: 6, GA: 4,
  HI: 4, ID: 6, IL: 6.25, IN: 7, IA: 6, KS: 6.5, KY: 6, LA: 4.45, ME: 5.5, MD: 6,
  MA: 6.25, MI: 6, MN: 6.875, MS: 7, MO: 4.225, MT: 0, NE: 5.5, NV: 6.85, NH: 0,
  NJ: 6.625, NM: 4.875, NY: 4, NC: 4.75, ND: 5, OH: 5.75, OK: 4.5, OR: 0, PA: 6,
  RI: 7, SC: 6, SD: 4.2, TN: 7, TX: 6.25, UT: 4.85, VT: 6, VA: 5.3, WA: 6.5,
  WV: 6, WI: 5, WY: 4, DC: 6,
};
const US_STATE_NAME_TO_CODE: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO",
  connecticut: "CT", delaware: "DE", florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID",
  illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA",
  maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN",
  mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV",
  "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY",
  "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR",
  pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD",
  tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT", virginia: "VA", washington: "WA",
  "west virginia": "WV", wisconsin: "WI", wyoming: "WY", "district of columbia": "DC",
};
// Parses a free-text business address ("412 Oak Ridge Ln, York PA 17403")
// into a 2-letter state code — same comma-split + trailing-segment
// approach lib/weather.ts's deriveWeatherLocation already uses for this
// address format, reused here rather than duplicated with different logic.
export const guessStateCodeFromAddress = (address: string): string | null => {
  const parts = (address || "").split(",").map(s => s.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const last = parts[parts.length - 1];
  const codeMatch = last.match(/\b([A-Z]{2})\b/);
  if (codeMatch && US_STATE_BASE_TAX_RATES[codeMatch[1]] !== undefined) return codeMatch[1];
  const nameOnly = last.replace(/\d+/g, "").trim().toLowerCase();
  return US_STATE_NAME_TO_CODE[nameOnly] || null;
};

export const deleteJobMediaByUrl = async (urls: (string | undefined | null)[]): Promise<void> => {
  const paths = urls.filter((u): u is string => !!u).map(jobMediaPathFromUrl).filter((p): p is string => !!p);
  if (paths.length === 0) return;
  try { await (supabase as any).storage.from(JOB_MEDIA_BUCKET).remove(paths); }
  catch (e: any) { console.warn("[MediaCleanup] Storage delete failed:", e?.message); }
};

// Sweeps completed jobs older than `retentionDays` and strips their
// photos/videos/checklist-item photos (both the JSONB references AND the
// actual Storage objects behind any `url`-backed one) — irreversible, only
// ever called when the owner has explicitly enabled this in Settings.
// Signatures (job.signOff) are deliberately left untouched — they're a
// service/approval record, not capture media. Called once per session from
// wherever it's wired in (see Dashboard.tsx), same "runs on page load,
// harmless no-op if nothing qualifies" pattern as Alfred's 7-day cleanup.
export const purgeOldJobMedia = async (
  jobs: any[],
  retentionDays: number,
  setJobs: (updater: (prev: any[]) => any[]) => void
): Promise<{ jobsPurged: number; filesDeleted: number }> => {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - retentionDays);
  const cutoffStr = cutoff.toISOString().slice(0, 10);
  const CHECKLIST_KEYS = ["preChecklist", "duringChecklist", "postChecklist"] as const;
  const hasMedia = (j: any) =>
    (j.photos || []).length > 0 || (j.videos || []).length > 0 ||
    CHECKLIST_KEYS.some(k => ((j[k] || []) as any[]).some((it: any) => (it.photos || []).length > 0));
  const candidates = jobs.filter(j => j.status === "completed" && j.scheduledDate && j.scheduledDate < cutoffStr && hasMedia(j));
  if (candidates.length === 0) return { jobsPurged: 0, filesDeleted: 0 };

  const paths: string[] = [];
  const collect = (arr: any[]) => (arr || []).forEach((m: any) => { const p = m.url && jobMediaPathFromUrl(m.url); if (p) paths.push(p); });
  for (const j of candidates) {
    collect(j.photos);
    collect(j.videos);
    for (const k of CHECKLIST_KEYS) for (const it of (j[k] || []) as any[]) collect(it.photos);
  }
  if (paths.length > 0) {
    try { await (supabase as any).storage.from(JOB_MEDIA_BUCKET).remove(paths); }
    catch (e: any) { console.warn("[MediaRetention] Storage delete failed (still clearing DB references):", e?.message); }
  }

  const stripJob = (j: any) => ({
    ...j,
    photos: [], videos: [],
    ...Object.fromEntries(CHECKLIST_KEYS.map(k => [k, (j[k] || []).map((it: any) => ({ ...it, photos: [] }))])),
  });
  const idSet = new Set(candidates.map(j => j.id));
  for (const j of candidates) {
    const stripped = stripJob(j);
    const patch = { photos: [], videos: [], preChecklist: stripped.preChecklist, duringChecklist: stripped.duringChecklist, postChecklist: stripped.postChecklist };
    await (supabase as any).from("jobs").update(patch).eq("id", j.id).then((r: any) => {
      if (r?.error) console.warn("[MediaRetention] job", j.id, "DB clear failed:", r.error.message);
    }).catch((e: any) => console.warn("[MediaRetention] job", j.id, "DB clear threw:", e?.message));
  }
  setJobs(prev => prev.map(j => idSet.has(j.id) ? stripJob(j) : j));
  console.log(`[MediaRetention] purged media from ${candidates.length} job(s) older than ${retentionDays} days, deleted ${paths.length} Storage file(s)`);
  return { jobsPurged: candidates.length, filesDeleted: paths.length };
};

// FEATURE — backfill: existing jobs captured BEFORE the Storage migration
// (see uploadJobMedia above) still carry full base64 photos/videos/signatures
// inline in the `jobs` table's JSONB columns — the original root cause of
// this project's Supabase egress overage (see supabase/migrations/0017).
// New captures already go to Storage; this is the one-time cleanup pass for
// everything captured before that existed. Owner-triggered only (Settings →
// Data), never automatic — rewriting/removing dataUrl is not reversible once
// the old row is overwritten, so each item is only stripped of its dataUrl
// AFTER its Storage upload is confirmed to have succeeded.
export interface MediaBackfillResult {
  jobsScanned: number;
  jobsUpdated: number;
  itemsMigrated: number;
  itemsFailed: number;
  bytesFreedApprox: number;
}

const dataUrlByteLength = (dataUrl: string): number => {
  const b64 = dataUrl.split(",")[1] || "";
  return Math.floor((b64.length * 3) / 4);
};

export const backfillJobMediaToStorage = async (
  jobs: any[],
  setJobs: (updater: (prev: any[]) => any[]) => void,
  onProgress?: (done: number, total: number) => void
): Promise<MediaBackfillResult> => {
  const CHECKLIST_KEYS = ["preChecklist", "duringChecklist", "postChecklist"] as const;
  const needsMigration = (j: any) =>
    (j.photos || []).some((p: any) => p.dataUrl && !p.url) ||
    (j.videos || []).some((v: any) => v.dataUrl && !v.url) ||
    (j.signOff?.sigData && !j.signOff?.sigUrl) ||
    CHECKLIST_KEYS.some(k => ((j[k] || []) as any[]).some((it: any) => (it.photos || []).some((p: any) => p.dataUrl && !p.url)));

  const candidates = jobs.filter(needsMigration);
  const result: MediaBackfillResult = { jobsScanned: candidates.length, jobsUpdated: 0, itemsMigrated: 0, itemsFailed: 0, bytesFreedApprox: 0 };
  if (candidates.length === 0) return result;

  // Migrates one photo/video-shaped item {id, dataUrl, ...} in place — on a
  // successful upload, dataUrl is deleted (base64 actually leaves the row)
  // and url is set; on failure the item is left completely untouched so it's
  // simply picked up again on the next run.
  const migrateItem = async (item: any, pathPrefix: string, defaultExt: string, defaultType: string): Promise<boolean> => {
    if (!item.dataUrl) return false;
    try {
      const blob = dataUrlToBlob(item.dataUrl);
      const url = await uploadJobMedia(blob, `${pathPrefix}-${item.id}.${defaultExt}`, blob.type || defaultType);
      if (!url) { result.itemsFailed++; return false; }
      result.bytesFreedApprox += dataUrlByteLength(item.dataUrl);
      delete item.dataUrl;
      item.url = url;
      result.itemsMigrated++;
      return true;
    } catch (e: any) {
      console.warn("[MediaBackfill] item", item.id, "failed:", e?.message);
      result.itemsFailed++;
      return false;
    }
  };

  let done = 0;
  for (const original of candidates) {
    const j = JSON.parse(JSON.stringify(original)); // deep clone — mutate freely, only commit on success
    let changed = false;

    for (const p of (j.photos || [])) if (p.dataUrl && !p.url) changed = (await migrateItem(p, `${j.id}/photo`, "jpg", "image/jpeg")) || changed;
    for (const v of (j.videos || [])) if (v.dataUrl && !v.url) changed = (await migrateItem(v, `${j.id}/video`, "mp4", "video/mp4")) || changed;
    for (const k of CHECKLIST_KEYS) for (const it of (j[k] || []) as any[]) for (const p of (it.photos || [])) if (p.dataUrl && !p.url) changed = (await migrateItem(p, `${j.id}/checklist`, "jpg", "image/jpeg")) || changed;
    // Signature uses a differently-named field (sigData/sigUrl, not
    // dataUrl/url) — handle it directly rather than forcing it through
    // migrateItem's generic {dataUrl/url} shape.
    if (j.signOff?.sigData && !j.signOff?.sigUrl) {
      try {
        const blob = dataUrlToBlob(j.signOff.sigData);
        const url = await uploadJobMedia(blob, `${j.id}/signature-${j.id}.png`, "image/png");
        if (url) {
          result.bytesFreedApprox += dataUrlByteLength(j.signOff.sigData);
          delete j.signOff.sigData;
          j.signOff.sigUrl = url;
          result.itemsMigrated++;
          changed = true;
        } else {
          result.itemsFailed++;
        }
      } catch (e: any) {
        console.warn("[MediaBackfill] signature for job", j.id, "failed:", e?.message);
        result.itemsFailed++;
      }
    }

    if (changed) {
      const patch = { photos: j.photos, videos: j.videos, preChecklist: j.preChecklist, duringChecklist: j.duringChecklist, postChecklist: j.postChecklist, signOff: j.signOff };
      const { error } = await (supabase as any).from("jobs").update(patch).eq("id", j.id);
      if (error) {
        console.warn("[MediaBackfill] job", j.id, "DB update failed:", error.message);
      } else {
        result.jobsUpdated++;
        setJobs(prev => prev.map(p => p.id === j.id ? { ...p, ...patch } : p));
      }
    }
    done++;
    onProgress?.(done, candidates.length);
  }
  console.log(`[MediaBackfill] scanned ${result.jobsScanned} job(s), updated ${result.jobsUpdated}, migrated ${result.itemsMigrated} item(s), ${result.itemsFailed} failed, ~${(result.bytesFreedApprox / 1024 / 1024).toFixed(1)}MB freed from the database`);
  return result;
};

// ITEM 10 — real OS-level "push-like" alerts for the owner (e.g. an employee's
// Report Problem) using the browser's built-in Notification API. This fires
// as long as the browser is running, even if the CRM tab isn't focused —
// there is NO server component here, so unlike true mobile push it can't
// reach the owner once the browser itself is fully closed; that would need a
// service worker + VAPID keys + a server endpoint to send from, which this
// single-page app (no backend server — see CLAUDE.md) doesn't have yet.
// Callers must never depend on this actually showing anything (permission
// may be denied/unsupported) — it's additive to the existing toast/bell and
// email, never a replacement for either.
export const desktopNotifsSupported = (): boolean => typeof window !== "undefined" && "Notification" in window;

export const desktopNotifPermission = (): NotificationPermission | "unsupported" =>
  desktopNotifsSupported() ? Notification.permission : "unsupported";

export const requestDesktopNotifPermission = async (): Promise<boolean> => {
  if (!desktopNotifsSupported()) return false;
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  try { const result = await Notification.requestPermission(); return result === "granted"; }
  catch { return false; }
};

export const notifyDesktop = (title: string, body?: string, onClick?: () => void): void => {
  if (!desktopNotifsSupported() || Notification.permission !== "granted") return;
  try {
    const n = new Notification(title, { body, icon: "/favicon.ico" });
    // BUG FIX — clock-out/report-problem notifications previously had no
    // click behavior at all; clicking one should bring the owner straight
    // to the relevant screen instead of just dismissing it.
    if (onClick) n.onclick = () => { window.focus(); onClick(); n.close(); };
  } catch { /* best-effort only */ }
};

// BLOCKER 6 (mobile round 9) — Alfred's multi-step tool chains (create
// customer → schedule job → assign employees) each write to Supabase with no
// retry, so one transient network blip on the FIRST step ("create_customer")
// failed the entire chain with no second attempt, even though the operation
// itself is safely re-runnable (a fresh uid() each time means a retry can
// never create a duplicate row from the first attempt half-succeeding).
// `fn` is a factory (not a bare promise) since a promise can only be awaited
// once — retrying means calling it again to get a fresh in-flight request.
export const withTimeoutRetry = async <T,>(fn: () => Promise<T>, ms: number, label: string, retries = 1): Promise<T> => {
  let lastErr: any;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await withTimeout(fn(), ms, label);
    } catch (e: any) {
      lastErr = e;
      if (attempt < retries) console.warn(`[${label}] attempt ${attempt + 1} failed — retrying:`, e?.message || e);
    }
  }
  throw lastErr;
};

// ─── OAuth intent flag ─────────────────────────────────────────────────────────
// Google sign-in is shared infrastructure between the owner's login page and
// the employee portal's login page — the auth callback alone can't tell which
// one initiated it. Set right before calling signInWithOAuth from the
// EMPLOYEE login screen (consumed once in App.tsx's resolveUserRole) so a
// Google sign-in with no matching employees row falls through to "employee"
// (shows "Account Not Linked") instead of defaulting to "owner".
const OAUTH_INTENT_KEY = "smocks.oauthIntent";
export function setOAuthIntent(intent: "employee"): void {
  try { sessionStorage.setItem(OAUTH_INTENT_KEY, intent); } catch { /* ignore */ }
}
export function consumeOAuthIntent(): "employee" | null {
  try {
    const v = sessionStorage.getItem(OAUTH_INTENT_KEY);
    if (v === "employee") { sessionStorage.removeItem(OAUTH_INTENT_KEY); return "employee"; }
  } catch { /* ignore */ }
  return null;
}

// ─── Where to land after a Google sign-in / connect ────────────────────────────
// BUG FIX — connecting (or reconnecting) Google always dropped the owner on
// the Google Workspace page, and so did Supabase quietly re-confirming an
// existing session (it reports that as a fresh "SIGNED_IN"), which looked
// like the app randomly jumping to the Google connection screen. Each
// "Connect Google" button records the page it was pressed on; after the
// OAuth round trip the app returns there (the dashboard for a plain sign-in).
const OAUTH_RETURN_KEY = "smocks.oauthReturnPage";
export function rememberOAuthReturnPage(page?: string): void {
  const p = page || (window.location.hash.replace(/^#\/?/, "").split(/[?&]/)[0]) || "dashboard";
  try { sessionStorage.setItem(OAUTH_RETURN_KEY, p); } catch { /* ignore */ }
}
export function consumeOAuthReturnPage(): string | null {
  try {
    const v = sessionStorage.getItem(OAUTH_RETURN_KEY);
    if (v) { sessionStorage.removeItem(OAUTH_RETURN_KEY); return v; }
  } catch { /* ignore */ }
  return null;
}

// ─── Last-owner-session flag ──────────────────────────────────────────────────
// Lets App.tsx seed hasCrmSession's initial state optimistically so a
// returning owner with a still-valid Supabase session renders straight into
// the dashboard instead of flashing the login form while the real session
// check resolves. Must be cleared (see App.tsx) the instant a session check
// comes back negative, or an expired/cleared session would leave the CRM
// shell rendered with nothing real backing it.
const LAST_OWNER_SESSION_KEY = "smocks.lastOwnerSession";
export function getLastOwnerSessionFlag(): boolean {
  try { return localStorage.getItem(LAST_OWNER_SESSION_KEY) === "1"; } catch { return false; }
}
export function setLastOwnerSessionFlag(active: boolean): void {
  try {
    if (active) localStorage.setItem(LAST_OWNER_SESSION_KEY, "1");
    else localStorage.removeItem(LAST_OWNER_SESSION_KEY);
  } catch { /* ignore */ }
}

// FIX 3 — same seeding trick as hasCrmSession above, applied to crmUserId.
// hasCrmSession being seeded true (so a returning owner renders straight into
// the CRM) used to leave a real window where the CRM — including JobsPage's
// crew-assign/request actions — was fully interactive before crmUserId had
// actually resolved from the async session bootstrap (a real network round
// trip). Anything gated on ownerId during that window failed with "still
// finishing sign-in" even though, from the owner's side, they were already
// looking at a fully-rendered Jobs page. Caching the last-known owner id
// (cleared the instant a session check comes back negative/different, same
// as the session flag) lets crmUserId be populated INSTANTLY for a returning
// owner, closing the window entirely for the common case.
const LAST_OWNER_ID_KEY = "smocks.lastOwnerId";
export function getLastOwnerId(): string {
  try { return localStorage.getItem(LAST_OWNER_ID_KEY) || ""; } catch { return ""; }
}
export function setLastOwnerId(id: string): void {
  try {
    if (id) localStorage.setItem(LAST_OWNER_ID_KEY, id);
    else localStorage.removeItem(LAST_OWNER_ID_KEY);
  } catch { /* ignore */ }
}

// ─── Route building (round 13, items 19/24) ─────────────────────────────────
// No Google Directions/Distance Matrix integration exists in this codebase
// (would mean a new billed API + a Cloudflare proxy function, out of scope
// for this pass) — this is a straight-line-distance nearest-neighbor route
// instead: greedy, starts from whichever job is scheduled earliest, then
// repeatedly picks the closest remaining stop. It's a real, useful ordering
// (typically within ~25% of true optimal for same-day local routes) using
// only lat/lng already stored on Job (set via AddressAutocomplete), with no
// external API calls or added cost. Jobs missing lat/lng fall back to
// scheduled-time order and are appended at the end, un-optimized.
export function haversineMiles(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 3958.8;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// startMinutes: minutes after the first stop starts. driveMinutes: estimated
// drive from the stop before (straight-line miles x 1.3 for roads, at 30 mph).
export interface RouteStop { jobId: string; kind: "job"; startMinutes?: number; driveMinutes?: number }
export interface RouteLunchStop { kind: "lunch"; afterMinutes: number; durationMinutes: number }
export type RouteEntry = (RouteStop & { estMinutes: number }) | RouteLunchStop;

// Shortest open path through the stops (straight-line miles): nearest stop
// first from `start` (or from each possible first stop when there is no
// start), then 2-opt swaps until nothing improves.
export function orderStopsShortest<T extends { lat: number; lng: number }>(stops: T[], start: { lat: number; lng: number } | null): T[] {
  if (stops.length <= 1) return [...stops];
  const d = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => haversineMiles(a.lat, a.lng, b.lat, b.lng);
  const length = (path: T[]) => path.reduce((sum, p, i) => sum + (i ? d(path[i - 1], p) : start ? d(start, p) : 0), 0);
  const greedy = (from: { lat: number; lng: number } | null, first?: T): T[] => {
    const rest = [...stops];
    const out: T[] = [];
    let cur: { lat: number; lng: number } | null = from;
    if (first) { rest.splice(rest.indexOf(first), 1); out.push(first); cur = first; }
    while (rest.length) {
      let bi = 0, bd = Infinity;
      for (let i = 0; i < rest.length; i++) { const x = cur ? d(cur, rest[i]) : 0; if (x < bd) { bd = x; bi = i; } }
      cur = rest.splice(bi, 1)[0];
      out.push(cur as T);
    }
    return out;
  };
  const untangle = (path: T[]): T[] => {
    let best = [...path], bestLen = length(best), improved = true, guard = 0;
    while (improved && guard++ < 200) {
      improved = false;
      for (let i = start ? 0 : 1; i < best.length - 1; i++) {
        for (let k = i + 1; k < best.length; k++) {
          const cand = [...best.slice(0, i), ...best.slice(i, k + 1).reverse(), ...best.slice(k + 1)];
          const len = length(cand);
          if (len < bestLen - 1e-9) { best = cand; bestLen = len; improved = true; }
        }
      }
    }
    return best;
  };
  if (start) return untangle(greedy(start));
  let best: T[] = [], bestLen = Infinity;
  for (const first of stops.slice(0, 40)) {
    const path = untangle(greedy(null, first));
    const len = length(path);
    if (len < bestLen) { best = path; bestLen = len; }
  }
  return best;
}

// "9:05", "09:05", "9:05 AM", "1:30 pm" -> minutes after midnight (null when
// there's no time). BUG FIX (owner report 2026-12-05, route "still off"):
// times were sorted as text, so "9:30" came after "10:00" when a time was
// saved without a leading zero (Jobs page, Alfred, imports).
export const timeToMinutes = (t?: string | null): number | null => {
  const m = /^\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]\.?m\.?)?/i.exec(String(t || ""));
  if (!m) return null;
  let h = Number(m[1]); const min = Number(m[2]);
  const ap = (m[3] || "").toLowerCase();
  if (ap.startsWith("p") && h < 12) h += 12;
  if (ap.startsWith("a") && h === 12) h = 0;
  return h * 60 + min;
};
export const minutesToHhmm = (n: number): string => `${String(Math.floor(n / 60) % 24).padStart(2, "0")}:${String(Math.round(n) % 60).padStart(2, "0")}`;

// A day's stops in the order they'll be driven (owner report 2026-12-03:
// "David Geller, who I was supposed to see first, wasn't even on the list").
// Stops with a time go by time. A stop with no time used to sort last (and
// on a long day sat at the bottom of a scrolled list); now it goes where it
// adds the least driving between the timed stops, using its map location.
// Only a stop with no time and no location goes last.
export function orderDayStops<T extends { scheduledTime?: string; lat?: number; lng?: number }>(stops: T[]): T[] {
  const has = (j: T) => typeof j.lat === "number" && typeof j.lng === "number";
  const mins = (j: T) => timeToMinutes(j.scheduledTime);
  const timed = stops.filter(j => mins(j) != null).sort((a, b) => (mins(a) as number) - (mins(b) as number));
  const untimed = stops.filter(j => mins(j) == null);
  const out: T[] = [...timed];
  for (const j of untimed.filter(has)) {
    const placed = out.filter(has);
    if (placed.length === 0) { out.push(j); continue; }
    const d = (a: T, b: T) => haversineMiles(a.lat as number, a.lng as number, b.lat as number, b.lng as number);
    // Cost of putting j right before placed[i] (i = placed.length means at the end).
    let best = 0, bestCost = Infinity;
    for (let i = 0; i <= placed.length; i++) {
      const prev = placed[i - 1], next = placed[i];
      const cost = (prev ? d(prev, j) : 0) + (next ? d(j, next) : 0) - (prev && next ? d(prev, next) : 0);
      if (cost < bestCost) { bestCost = cost; best = i; }
    }
    const at = best < placed.length ? out.indexOf(placed[best]) : out.length;
    out.splice(at, 0, j);
  }
  return [...out, ...untimed.filter(j => !has(j))];
}

// Where a stop with no time goes in a day that already has an order, and the
// time that keeps it there (owner report 2026-12-05: "if he adds someone on
// the day it just adds them on the bottom"). The stop goes where it adds the
// least driving between the day's stops (by map location) and gets a time
// between the stops before and after it, so no other stop moves. Returns
// null when the day has no timed stops with a location to fit it between.
export function placeStopInDay<T extends { id?: string; scheduledTime?: string; lat?: number; lng?: number }>(
  day: T[], stop: { lat: number; lng: number }, opts: { gapAfterLast?: number; leadBeforeFirst?: number; keepFirst?: boolean; keepLast?: boolean } = {},
): { index: number; time: string } | null {
  const ordered = orderDayStops(day.filter(j => timeToMinutes(j.scheduledTime) != null));
  const placed = ordered.filter(j => typeof j.lat === "number" && typeof j.lng === "number");
  if (placed.length === 0) return null;
  const d = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => haversineMiles(a.lat, a.lng, b.lat, b.lng);
  let best = 0, bestCost = Infinity;
  // keepFirst / keepLast: the day's first / last stop is locked there, so
  // the new stop can't go in front of / behind it.
  const firstOk = opts.keepFirst ? 1 : 0;
  const lastOk = opts.keepLast ? placed.length - 1 : placed.length;
  for (let i = 0; i <= placed.length; i++) {
    if ((i < firstOk || i > lastOk) && firstOk <= lastOk) continue;
    const prev = placed[i - 1] as any, next = placed[i] as any;
    const cost = (prev ? d(prev, stop) : 0) + (next ? d(stop, next) : 0) - (prev && next ? d(prev, next) : 0);
    if (cost < bestCost - 1e-9) { bestCost = cost; best = i; }
  }
  const next = placed[best];
  // Neighbours in the full order (stops without a location keep their spot).
  const at = next ? ordered.indexOf(next) : ordered.length;
  const before = at > 0 ? timeToMinutes(ordered[at - 1].scheduledTime) as number : null;
  const after = at < ordered.length ? timeToMinutes(ordered[at].scheduledTime) as number : null;
  let t: number;
  if (before != null && after != null) t = after - before >= 2 ? before + Math.floor((after - before) / 2) : before;
  else if (after != null) t = Math.max(0, after - (opts.leadBeforeFirst ?? 10));
  else t = Math.min(23 * 60 + 59, (before as number) + (opts.gapAfterLast ?? 10));
  return { index: at, time: minutesToHhmm(t) };
}

// Stops whose map location is exactly the same as a stop at a different
// address — almost always a lookup that only found the street or the town
// (live data 2026-12-05: one of Will's stops had another stop's exact
// location, so the route treated the two as one place). Returns their ids.
// Two customers at the same address (a duplex) are not counted.
export function sameSpotStops<T extends { id: string; lat?: number; lng?: number; address?: string }>(stops: T[]): string[] {
  const norm = (a?: string) => String(a || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const byPoint = new Map<string, T[]>();
  for (const s of stops) {
    if (typeof s.lat !== "number" || typeof s.lng !== "number") continue;
    const k = `${s.lat.toFixed(5)},${s.lng.toFixed(5)}`;
    const list = byPoint.get(k);
    if (list) list.push(s); else byPoint.set(k, [s]);
  }
  const out: string[] = [];
  byPoint.forEach(list => { if (new Set(list.map(s => norm(s.address))).size > 1) out.push(...list.map(s => s.id)); });
  return out;
}

// Stops over several days in the order they'll be driven: by day, then each
// day in its route order (times compared as times, not text).
export function routeOrder<T extends { scheduledDate?: string; scheduledTime?: string; lat?: number; lng?: number }>(stops: T[]): T[] {
  const byDay = new Map<string, T[]>();
  for (const j of stops) { const d = String(j.scheduledDate || "").slice(0, 10); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d)!.push(j); }
  return [...byDay.keys()].sort().flatMap(d => orderDayStops(byDay.get(d)!));
}

// Builds a same-day route order for a set of jobs, each needing lat/lng and
// an estimated on-site duration (minutes). Inserts a lunch break entry once
// cumulative elapsed time crosses lunchEarliestMinutes (minutes since route
// start, e.g. 240 = 4 hours in) — 0/undefined lunchMinutes skips it entirely.
// BUG FIX (owner report) — "I clicked optimize route and it put him at the
// very bottom... he's in Mechanicsburg ... he would have been before." The
// order used to start at whichever stop had the earliest saved time and then
// hop to the nearest stop each time, so once times were saved the same stop
// always came first, and an out-of-the-way stop was simply left for last
// even when it sat on the way. Now the route starts from the owner's start
// address when there is one (else the best end of the route), is built
// nearest-stop-first, and is then untangled (2-opt) until no swap of two
// legs makes the total drive shorter.
export function buildOptimizedRoute(
  jobs: Array<{ id: string; lat?: number; lng?: number; scheduledTime?: string; estMinutes: number }>,
  opts: { lunchMinutes?: number; lunchEarliestMinutes?: number; start?: { lat: number; lng: number } | null; keepOrder?: boolean } = {}
): RouteEntry[] {
  // keepOrder: the owner moved stops by hand; keep their order and only
  // work out the drive and arrival times.
  if (opts.keepOrder) return routeTimes(jobs, opts);
  const withCoords = jobs.filter(j => typeof j.lat === "number" && typeof j.lng === "number");
  const withoutCoords = jobs.filter(j => !(typeof j.lat === "number" && typeof j.lng === "number"))
    .sort((a, b) => (timeToMinutes(a.scheduledTime) ?? 1439) - (timeToMinutes(b.scheduledTime) ?? 1439));
  const ordered = orderStopsShortest(withCoords as Array<{ lat: number; lng: number } & (typeof jobs)[number]>, opts.start || null);
  return routeTimes([...ordered, ...withoutCoords], opts);
}

// OWNER REQUEST (2026-12-02): lock some stops in place (e.g. stops 1, 2
// and 5) and optimize the rest around them. Locked stops keep their exact
// position; the other stops are put in the shortest order into the open
// positions, then pairs of open positions are swapped while that shortens
// the drive. Stops without a map location keep their place.
export function orderWithLocks<T extends { id: string; lat?: number; lng?: number }>(current: T[], locked: Set<string>, start: { lat: number; lng: number } | null): T[] {
  const has = (x: T) => typeof x.lat === "number" && typeof x.lng === "number";
  const isFixed = (x: T) => locked.has(x.id) || !has(x);
  const free = current.filter(x => !isFixed(x)) as Array<T & { lat: number; lng: number }>;
  if (free.length <= 1) return [...current];
  const shortest = orderStopsShortest(free, start);
  const out = current.map(x => (isFixed(x) ? x : (shortest.shift() as T)));
  const pathLen = (path: T[]) => {
    let sum = 0; let prev: { lat: number; lng: number } | null = start;
    for (const x of path) { if (!has(x)) continue; if (prev) sum += haversineMiles(prev.lat, prev.lng, x.lat!, x.lng!); prev = { lat: x.lat!, lng: x.lng! }; }
    return sum;
  };
  const openIdx = out.map((x, i) => (isFixed(x) ? -1 : i)).filter(i => i >= 0);
  let best = out, bestLen = pathLen(out), improved = true, guard = 0;
  while (improved && guard++ < 100) {
    improved = false;
    for (let a = 0; a < openIdx.length; a++) for (let b = a + 1; b < openIdx.length; b++) {
      const cand = [...best];
      [cand[openIdx[a]], cand[openIdx[b]]] = [cand[openIdx[b]], cand[openIdx[a]]];
      const len = pathLen(cand);
      if (len < bestLen - 1e-9) { best = cand; bestLen = len; improved = true; }
    }
  }
  return best;
}

function routeTimes(
  fullOrder: Array<{ id: string; lat?: number; lng?: number; scheduledTime?: string; estMinutes: number }>,
  opts: { lunchMinutes?: number; lunchEarliestMinutes?: number }
): RouteEntry[] {
  const lunchMinutes = opts.lunchMinutes || 0;
  const lunchEarliest = opts.lunchEarliestMinutes ?? 240;
  const entries: RouteEntry[] = [];
  let elapsed = 0;
  let lunchInserted = lunchMinutes <= 0;
  let prev: (typeof fullOrder)[number] | null = null;
  for (const j of fullOrder) {
    if (!lunchInserted && elapsed >= lunchEarliest) {
      entries.push({ kind: "lunch", afterMinutes: elapsed, durationMinutes: lunchMinutes });
      elapsed += lunchMinutes;
      lunchInserted = true;
    }
    const canMeasure = prev && typeof prev.lat === "number" && typeof j.lat === "number";
    const driveMinutes = !prev ? 0 : canMeasure ? Math.max(3, Math.round(haversineMiles(prev.lat!, prev.lng!, j.lat!, j.lng!) * 1.3 / 30 * 60)) : 10;
    elapsed += driveMinutes;
    entries.push({ kind: "job", jobId: j.id, estMinutes: j.estMinutes, startMinutes: elapsed, driveMinutes });
    elapsed += j.estMinutes;
    prev = j;
  }
  return entries;
}
