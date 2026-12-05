// Repeat-date math for recurring jobs. Lives here, with no imports, so the
// server (functions/api/_lib) can use the same rules as the app. utils.ts
// re-exports everything.

export const recurringFreqs = [
  { key: "weekly",    label: "Weekly",    days: 7   },
  { key: "biweekly",  label: "Bi-Weekly", days: 14  },
  { key: "monthly",   label: "Monthly",   days: 30  },
  { key: "quarterly", label: "Quarterly", days: 90  },
  { key: "biannual",  label: "Bi-Annual", days: 182 },
  { key: "annual",    label: "Annual",    days: 365 },
];

// Local calendar date (YYYY-MM-DD).
const todayLocal = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// One-time move (owner request 2026-12-03): a visit moved to another day for
// one time only carries the tag "usual-cycle:<original date>". Its repeats
// keep counting from that original date, so the move doesn't shift every
// later visit. Without the tag nothing changes.
export const USUAL_CYCLE_TAG = "usual-cycle:";
export const usualCycleDate = (job: any): string => {
  const t = (Array.isArray(job?.tags) ? job.tags : []).find((x: any) => typeof x === "string" && x.startsWith(USUAL_CYCLE_TAG));
  const d = t ? t.slice(USUAL_CYCLE_TAG.length) : "";
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : "";
};
// BUG FIX (trash audit 2026-12-05) — a visit moved EARLIER for one time only
// (usual Thursday Dec 10, done Tuesday Dec 8) counted its next visit from
// the moved date (Mar 9) instead of the usual one (Mar 11): the anchor was
// only used when it was before the moved date. The usual date's own visit is
// the one that was moved, so the next visit is the first repeat AFTER the
// anchor that is also after `from`, whichever way the visit moved.
export const computeNextRecurringDate = (job: { recurringMode?: string; recurringFreq?: string; recurringInterval?: number; recurringWeekdays?: number[]; scheduledDate?: string; tags?: any }, fromDateStr?: string): string => {
  const from = fromDateStr || job.scheduledDate || todayLocal();
  const anchor = usualCycleDate(job);
  if (!anchor) return nextRecurringDateRaw(job, from);
  let d = anchor;
  for (let i = 0; i < 400 && (i === 0 || d <= from); i++) { const n = nextRecurringDateRaw(job, d); if (n <= d) return nextRecurringDateRaw(job, from); d = n; }
  return d > from ? d : nextRecurringDateRaw(job, from);
};
const nextRecurringDateRaw = (job: { recurringMode?: string; recurringFreq?: string; recurringInterval?: number; recurringWeekdays?: number[]; scheduledDate?: string }, fromDateStr?: string): string => {
  const from = new Date((fromDateStr || job.scheduledDate || todayLocal()) + "T12:00:00");
  const mode = job.recurringMode || "preset";
  if (mode === "weekdays" && Array.isArray(job.recurringWeekdays) && job.recurringWeekdays.length > 0) {
    const wanted = new Set(job.recurringWeekdays);
    // BUG FIX (2026-12-02) — this reused one Date and called setDate(day + i)
    // on it each loop. Once it rolled into the next month, the next
    // setDate(32) jumped a whole month ahead, so a one-day weekly repeat
    // near the end of a month (a Wednesday stop on Nov 25) never found its
    // next day and fell back to the same date. Start from `from` every time.
    for (let i = 1; i <= 14; i++) {
      const d = new Date(from);
      d.setDate(from.getDate() + i);
      if (wanted.has(d.getDay())) return d.toISOString().slice(0, 10);
    }
    return from.toISOString().slice(0, 10);
  }
  if (mode === "days") {
    const n = Math.max(1, Number(job.recurringInterval) || 1);
    const d = new Date(from); d.setDate(d.getDate() + n);
    return d.toISOString().slice(0, 10);
  }
  if (mode === "weeks") {
    const n = Math.max(1, Number(job.recurringInterval) || 1);
    const d = new Date(from); d.setDate(d.getDate() + n * 7);
    return d.toISOString().slice(0, 10);
  }
  if (mode === "months") {
    const n = Math.max(1, Number(job.recurringInterval) || 1);
    const d = new Date(from); d.setMonth(d.getMonth() + n);
    return d.toISOString().slice(0, 10);
  }
  // Preset (back-compat): fixed day-count lookup, same table used before
  // custom schedules existed.
  const days = recurringFreqs.find(f => f.key === job.recurringFreq)?.days || 30;
  const d = new Date(from); d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};
