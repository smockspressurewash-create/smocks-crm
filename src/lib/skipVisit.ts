// "Customer cancelled" for one visit (owner request 2026-12-03: "sometimes
// Will has clients that cancel beforehand, so make sure he has an easy
// cancel button").
//
// A repeating stop skips just this visit: the job moves to its next repeat
// date (keeping its time, so the saved route order stays), and the skip is
// noted on the job. A one-time job is cancelled. Nothing is charged, and the
// Google Calendar event follows on its own (lib/calendarSync.ts).
// Imports only ./recurrence (no app code) so the server's customer Alfred
// can skip a visit by the same rule.
import { computeNextRecurringDate } from "./recurrence";

const localDateStr = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export interface SkipPlan { patch: Record<string, any>; nextDate: string | null; label: string }

// `others` (optional): the customer's other jobs. BUG FIX (trash audit
// 2026-12-05) — skipping a visit whose customer already has their next
// visit booked (a leftover row: an old visit still open next to the real
// one) moved it onto that next visit, so the customer had two stops that
// day (two texts, two card charges). When the next visit is already booked,
// this one is cancelled instead; the booked one stays as it is.
export function skipVisitPlan(job: any, reason = "customer cancelled", todayYmd?: string, others?: any[]): SkipPlan {
  const day = todayYmd || localDateStr();
  const from = String(job?.scheduledDate || day).slice(0, 10);
  const note = (text: string) => [...(Array.isArray(job?.commLog) ? job.commLog : []), { id: `skip-${Date.now()}`, type: "note", date: day, note: text }];
  const booked = job?.isRecurring && Array.isArray(others)
    ? others.filter(o => o && o.id !== job.id && o.customerId === job.customerId && (o.serviceCategory || "") === (job.serviceCategory || "")
        && o.status !== "cancelled" && o.status !== "completed" && !o.completedAt && String(o.scheduledDate || "").slice(0, 10) > day)
      .map(o => String(o.scheduledDate).slice(0, 10)).sort()[0]
    : undefined;
  if (booked) {
    return {
      nextDate: booked,
      label: `Skip this visit (next: ${booked})`,
      patch: { status: "cancelled", cancelReason: "Skipped — next visit already booked", commLog: note(`🚫 ${from} visit skipped — ${reason}. Next visit ${booked} (already booked).`) },
    };
  }
  if (job?.isRecurring) {
    let next = computeNextRecurringDate(job, from);
    for (let i = 0; i < 60 && next <= day; i++) { const n = computeNextRecurringDate(job, next); if (n <= next) break; next = n; }
    if (next > from && next > day) {
      return {
        nextDate: next,
        label: `Skip this visit (next: ${next})`,
        patch: { scheduledDate: next, status: "scheduled", arrivedAt: null, clockInAt: null, commLog: note(`🚫 ${from} visit skipped — ${reason}. Next visit ${next}.`) },
      };
    }
  }
  return { nextDate: null, label: "Cancel this job", patch: { status: "cancelled", commLog: note(`🚫 Cancelled — ${reason}.`) } };
}
