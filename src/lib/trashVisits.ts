// Which trash can visits are real stops still to come, and what the next
// visit of a finished one looks like.
//
// Trash can audit (2026-12-05). The Trash Cans page, the scheduler's day
// texts, its roll-forward of missed stops and its "book the next visit"
// catch-up each decided on their own which rows were stops. Rows the crew
// had started or finished but that never closed (status stuck at "in
// progress", or reverted after the finish) were treated as stops still to
// come: their repeats showed on the schedule, got texts, and the customer
// never got a real next visit. The same rules now live here, for the app and
// the scheduler (functions/api/_lib/trashDayTexts.ts) alike.
//
// Imports only ./recurrence (no app code), so Cloudflare Functions can use it.
import { computeNextRecurringDate, usualCycleDate, USUAL_CYCLE_TAG } from "./recurrence";

const YMD = /^\d{4}-\d{2}-\d{2}$/;
export const visitDay = (j: any): string => {
  const d = String(j?.scheduledDate || "").slice(0, 10);
  return YMD.test(d) ? d : "";
};
const customerKey = (j: any) => `${j?.owner_id || ""}|${j?.customerId || j?.id || ""}`;

// ─── What state a visit is in ─────────────────────────────────────────────
// Finished: marked completed, or has a finish time (a finish whose status
// was later flipped back by an old copy of the job still happened).
export const visitFinished = (j: any): boolean => j?.status === "completed" || !!j?.completedAt;
// The crew got there (I'm here, clocked in, or the job was started).
export const visitStarted = (j: any): boolean => j?.status === "in_progress" || !!j?.arrivedAt || !!j?.clockInAt;
// "Cans not out" was used on the stop (its fee charged or waiting to be
// collected): the crew was there, the visit is over and stays open.
export const visitCansNotOut = (j: any): boolean => Number(j?.inconvenienceFeeCharged) > 0 || j?.inconvenienceFeePendingConfirmation === true;
// The crew went there: started, or cans not out.
export const visitAttended = (j: any): boolean => visitStarted(j) || visitCansNotOut(j);
// Not cancelled, not finished, and has a date.
export const visitOpen = (j: any): boolean => !!j && j.status !== "cancelled" && !visitFinished(j) && !!visitDay(j);
// A visit still to come: open and dated today or later, or a past visit
// nobody went to (a missed stop; the scheduler moves it to its next date).
export const visitUpcoming = (j: any, today: string): boolean => visitOpen(j) && (visitDay(j) >= today || !visitAttended(j));
// A past visit the crew went to (started, finished, or cans not out) that
// never closed. It happened, so it is not a stop still to come, and its
// customer's next visit must be booked from it.
export const visitStale = (j: any, today: string): boolean =>
  !!j && j.status !== "cancelled" && j.status !== "completed" && !!visitDay(j) && visitDay(j) < today && (visitAttended(j) || !!j.completedAt);

// The rows that make up the schedule from `today` on: visits still to come,
// minus a missed past stop whose customer already has a visit coming (that
// stop is a leftover; moving it forward would book the customer twice).
export function liveTrashRows<T = any>(rows: T[], today: string): T[] {
  const list = (Array.isArray(rows) ? rows : []).filter(Boolean) as any[];
  const hasComing = new Set(list.filter(j => visitOpen(j) && visitDay(j) >= today).map(customerKey));
  return list.filter(j => {
    if (!visitUpcoming(j, today) || j.dayAssignmentConfirmed === false) return false;
    if (visitDay(j) >= today) return true;
    return !hasComing.has(customerKey(j));
  }) as T[];
}

// ─── Dates ────────────────────────────────────────────────────────────────
// The visit's own date and its repeats, up to and including `end`.
export function visitDates(job: any, end: string, max = 60): string[] {
  const out: string[] = [];
  let d = visitDay(job);
  for (let i = 0; d && i < max && d <= end; i++) {
    out.push(d);
    if (!job?.isRecurring) break;
    const n = computeNextRecurringDate(job, d);
    if (!n || n <= d) break;
    d = n;
  }
  return out;
}
// The visit after this one (its next repeat), or "" when it doesn't repeat.
export const followingVisitDate = (job: any): string => {
  const d = visitDay(job);
  if (!d || !job?.isRecurring) return "";
  const n = computeNextRecurringDate(job, d);
  return n && n > d ? n : "";
};

// Owner request (Will, 2026-12-10): "book one quarter ahead so clients can
// see it, so it always has 2 quarters booked". Each customer keeps ONE real
// visit row (the scheduler texts and rolls forward from that row; a second
// row would double the texts), and the visit after it is shown as booked on
// the Calendar and in the customer portal. When the real visit is finished,
// that next visit becomes the real row and the one after it is shown.
// Returns each repeat of the live trash rows from `start` to `end`, minus
// the row's own date and any day the customer already has a real visit.
export function trashRepeatsBetween<T = any>(rows: T[], start: string, end: string): { date: string; job: T }[] {
  const list = (Array.isArray(rows) ? rows : []).filter((j: any) => j && j.serviceCategory === "trash_can") as any[];
  const real = new Set(list.filter(j => j.status !== "cancelled" && visitDay(j)).map(j => `${customerKey(j)}|${visitDay(j)}`));
  const out: { date: string; job: T }[] = [];
  const seen = new Set<string>();
  for (const j of liveTrashRows(list, start)) {
    if (!j.isRecurring) continue;
    visitDates(j, end).forEach((d, i) => {
      const k = `${customerKey(j)}|${d}`;
      if (i === 0 || d < start || real.has(k) || seen.has(k)) return;
      seen.add(k);
      out.push({ date: d, job: j });
    });
  }
  return out;
}

// True when this visit (or one of its repeats) falls on `day`.
export const visitOnDay = (job: any, day: string): boolean => visitDates(job, day, 400).includes(day);
// The first repeat on or after `day`, counting from the visit's date.
export function firstRepeatOnOrAfter(job: any, day: string): string {
  let d = visitDay(job);
  for (let i = 0; d && i < 400 && d < day; i++) {
    const n = computeNextRecurringDate(job, d);
    if (!n || n <= d) return "";
    d = n;
  }
  return d;
}

// The date the next visit of a finished (or started) visit goes on: its next
// repeat, or, when that is already past (a weekly stop finished late), the
// first repeat from today on. Never further than that.
export function nextVisitDate(job: any, today: string): string {
  const from = visitDay(job);
  if (!from || !job?.isRecurring) return "";
  let d = computeNextRecurringDate(job, from);
  for (let i = 0; d && i < 400 && d < today; i++) {
    const n = computeNextRecurringDate(job, d);
    if (!n || n <= d) break;
    d = n;
  }
  return d && d > from ? d : "";
}

// ─── The next visit's row ─────────────────────────────────────────────────
// Tags that belong to one visit: the one-time move anchor, a failed card
// charge, a reported problem, "needs scheduling". The next visit starts clean.
export const ONE_VISIT_TAGS = ["Problem", "Card failed", "Not charged", "Needs Scheduling"];
export const nextVisitTags = (tags: any): string[] =>
  (Array.isArray(tags) ? tags : []).filter((t: any) => !(typeof t === "string" && (t.startsWith(USUAL_CYCLE_TAG) || ONE_VISIT_TAGS.includes(t))));

// Fields that only describe one visit (how it was paid, invoiced, signed,
// cancelled, rescheduled, its fee...). Dropped from the next visit, so the
// database default applies. Legacy bad fields (organizationId, org_id) too.
const VISIT_ONLY_FIELDS = [
  "organizationId", "org_id", "created_at", "updated_at",
  "inconvenienceFeeCharged", "inconvenienceFeeChargedAt", "inconvenienceFeePendingConfirmation",
  "paymentStatus", "paymentType", "amountCollected", "tip", "invoiceSentAt", "pipelineStage", "stageChangedAt", "lostReason",
  "cancelReason", "cancelledAt", "noShow", "needsReschedule", "rescheduleRequested", "rescheduleRequestNote", "rescheduleRequestedAt",
  "skipReviewRequest", "rainGuaranteeDate", "weatherOverride", "managerSignatureDataUrl", "managerSignedAt", "managerSignedBy", "workOrderSummarySentAt",
  "photoRequirementTags", "lunchExceeded",
] as const;

// A copy of `job` ready to be its next visit: per-visit fields dropped, the
// rest (price, discounts, tax, cans, notes, crew, time, address, repeat
// rule, route day) kept. Fields are only reset when the job already has them,
// so nothing new reaches the insert (an unknown column fails the whole row).
export function resetVisitFields<T extends Record<string, any>>(job: T): T {
  const copy: any = { ...(job || {}) };
  for (const f of VISIT_ONLY_FIELDS) delete copy[f];
  const reset = (k: string, v: any) => { if (Object.prototype.hasOwnProperty.call(copy, k)) copy[k] = v; };
  reset("status", "scheduled");
  reset("completedAt", null);
  reset("arrivedAt", null);
  reset("clockInAt", null);
  reset("lunchStartAt", null);
  reset("lunchMinutes", 0);
  reset("loggedHours", 0);
  reset("signOff", null);
  reset("photos", []);
  reset("videos", []);
  reset("chemicalsUsed", []);
  reset("commLog", []);
  reset("equipmentChecked", false);
  reset("googleEventId", null);
  reset("crewGoogleEventIds", {});
  for (const k of ["checklist", "preChecklist", "duringChecklist", "postChecklist"]) {
    if (Array.isArray(copy[k])) copy[k] = copy[k].map((c: any) => ({ ...c, done: false }));
  }
  if (Object.prototype.hasOwnProperty.call(copy, "tags")) copy.tags = nextVisitTags(copy.tags);
  return copy;
}

// The full next-visit row (id and date set, status scheduled).
export function buildNextVisit(job: any, nextDate: string, id: string): any {
  return { ...resetVisitFields(job), id, status: "scheduled", scheduledDate: nextDate, completedAt: null, arrivedAt: null, clockInAt: null };
}

// ─── The visit a customer card on the Trash Cans page manages ────────────
// Their next visit to come; else a missed one; else their latest visit of
// any kind (so an off-schedule customer can be put back on). A past visit
// that was started but never closed is never picked while a real one exists.
export function customerVisit<T = any>(rows: T[], customerId: string, today: string): T | undefined {
  const mine = (Array.isArray(rows) ? rows : []).filter((j: any) => j && j.customerId === customerId) as any[];
  const byDate = (a: any, b: any) => visitDay(a).localeCompare(visitDay(b));
  const coming = mine.filter(j => visitOpen(j) && visitDay(j) >= today).sort(byDate);
  if (coming[0]) return coming[0];
  const missed = mine.filter(j => visitOpen(j) && !visitAttended(j)).sort(byDate).reverse();
  if (missed[0]) return missed[0];
  return [...mine].sort(byDate).reverse()[0];
}

// The usual weekday a customer is cleaned on (0 = Sunday ... 6 = Saturday):
// the day of the usual cycle when this visit was moved for one time only.
export const usualWeekday = (job: any): number | null => {
  const d = usualCycleDate(job) || visitDay(job);
  return d ? new Date(d + "T12:00:00Z").getUTCDay() : null;
};

// ─── The repeat as a menu choice ──────────────────────────────────────────
// What the Trash Cans edit box should show for a job's repeat, read from the
// rule itself (a 13-week repeat is quarterly even when recurringFreq is
// missing or out of date). "" when it matches no menu choice.
export function repeatChoice(job: any): string {
  if (!job?.isRecurring) return "one_time";
  const mode = job.recurringMode || "preset";
  const n = Math.max(1, Number(job.recurringInterval) || 1);
  if (mode === "weekdays") return Array.isArray(job.recurringWeekdays) && job.recurringWeekdays.length === 1 ? "weekly" : "";
  if (mode === "weeks") return ({ 1: "weekly", 2: "biweekly", 4: "monthly", 13: "quarterly" } as Record<number, string>)[n] || "";
  if (mode === "days") return ({ 7: "weekly", 14: "biweekly", 30: "monthly", 90: "quarterly", 91: "quarterly" } as Record<number, string>)[n] || "";
  if (mode === "months") return ({ 1: "monthly", 3: "quarterly" } as Record<number, string>)[n] || "";
  return ["weekly", "biweekly", "monthly", "quarterly"].includes(job.recurringFreq) ? job.recurringFreq : "";
}

// ─── Repeating customers with no next visit booked ───────────────────────
// Owner report 2026-12-10: "it doesn't automatically book everybody every
// quarter". Finishing a visit books the next one, but a visit marked done
// another way (a database repair, an old app version, a failed save) can
// leave a repeating customer with nothing booked. Returns each such
// customer's latest finished visit: trash can visits only, still repeating,
// nothing open for that customer, and no later visit cancelled (cancelled
// means they were taken off the schedule).
export function visitsMissingNext<T = any>(rows: T[]): T[] {
  const byCustomer = new Map<string, any[]>();
  for (const j of (Array.isArray(rows) ? rows : []) as any[]) {
    if (!j?.customerId || j.serviceCategory !== "trash_can" || !visitDay(j)) continue;
    const list = byCustomer.get(j.customerId) || [];
    list.push(j);
    byCustomer.set(j.customerId, list);
  }
  const out: any[] = [];
  for (const list of byCustomer.values()) {
    if (list.some(visitOpen)) continue;
    const latest = [...list].sort((a, b) => visitDay(b).localeCompare(visitDay(a)))[0];
    if (!latest || latest.status !== "completed" || !latest.isRecurring) continue;
    out.push(latest);
  }
  return out as T[];
}
