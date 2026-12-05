// Where a new trash can customer from the public signup form goes on the
// schedule (functions/api/public-data.ts, submit_trashcan_signup).
//
// Trash can audit (2026-12-05). The owner's rules: every customer of a cycle
// is cleaned in the same week (quarterly = every 13 weeks), each on their own
// weekday (Monday to Saturday), and a stop goes on the day that already
// covers its area, never as a lone stop on another day. The old placement
// picked the weekday with the fewest open rows (leftover rows that were
// started or finished long ago counted too, Sunday too), ignored the area,
// and started the repeat from the first visit, so a quarterly signup's next
// visits landed in a different week from everyone else's.
//
// Now: the route day whose customers share the new address's ZIP code (else
// its town) wins; the least busy day breaks ties. The first visit is the next
// such day (not today, skipping holiday weeks). When the first visit isn't in
// the cycle week, it stands in for the nearest cycle visit (tag
// usual-cycle:<date>, the same tag a one-time move uses), so the repeats
// after it fall in the cycle week with everyone else's.
// Imports only ./recurrence and ./trashVisits, so the server can use it.
import { usualCycleDate, USUAL_CYCLE_TAG } from "./recurrence";
import { liveTrashRows, visitDay } from "./trashVisits";

const DAY_MS = 86400000;
const utc = (d: string) => Date.parse(d + "T12:00:00Z");
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);
const weekdayOf = (d: string) => new Date(utc(d)).getUTCDay();
// Monday of the week (Monday to Sunday) holding `d`.
const mondayOf = (d: string) => ymd(utc(d) - ((weekdayOf(d) + 6) % 7) * DAY_MS);
const weeksBetween = (a: string, b: string) => Math.round((utc(mondayOf(b)) - utc(mondayOf(a))) / (7 * DAY_MS));
const addWeeks = (d: string, n: number) => ymd(utc(d) + n * 7 * DAY_MS);

const partsOf = (address: string) => String(address || "").split(",").map(s => s.trim()).filter(Boolean);

// The ZIP code of an address ("123 Main St, York, PA 17402" -> "17402"); a
// house number is never taken for one.
export const zipOf = (address: string): string => {
  const parts = partsOf(address);
  for (let i = parts.length - 1; i >= 1; i--) {
    const m = parts[i].match(/\b(\d{5})(?:-\d{4})?\b/);
    if (m) return m[1];
  }
  const m = String(address || "").match(/[A-Za-z]{2}\s+(\d{5})(?:-\d{4})?\s*$/);
  return m ? m[1] : "";
};

// The town of an address, lower case ("123 Main St, York, PA 17402" and
// "412 Oak Ridge Ln, York PA" -> "york"); "" when it can't be told.
export const townOf = (address: string): string => {
  const parts = partsOf(address);
  const clean = (s: string) => s.replace(/\b\d{5}(?:-\d{4})?\b/g, " ").replace(/\b(USA|United States)\b/i, " ")
    .trim().replace(/(^|\s+)[A-Za-z]{2}$/, "").trim().toLowerCase();
  for (let i = parts.length - 1; i >= 1; i--) {
    const t = clean(parts[i]);
    if (t) return t;
  }
  return "";
};

// The repeat interval in weeks (13 for quarterly), or 0 when the repeat isn't
// counted in whole weeks (weekly by weekday, one-time).
const cycleWeeks = (job: any): number => (job?.isRecurring && job.recurringMode === "weeks" ? Math.max(1, Number(job.recurringInterval) || 1) : 0);

export interface SignupPlacement { weekday: number; scheduledDate: string; usualCycle: string | null; reason: string }

export function placeTrashSignup(opts: {
  rows: any[]; address: string; today: string; holidays?: string[];
  // The repeat the new job gets on a given weekday (lib/bulkImportCore
  // recurrenceFor), or null for a one-time cleaning.
  repeatFor: ((wd: number) => Record<string, any>) | null;
}): SignupPlacement | null {
  const { rows, address, today } = opts;
  const holidays = Array.isArray(opts.holidays) ? opts.holidays.filter(h => /^\d{4}-\d{2}-\d{2}$/.test(String(h))) : [];
  // The schedule as it stands: visits still to come (not leftovers that
  // were started or finished long ago), each customer once.
  const live = liveTrashRows((rows || []).filter(r => r && (r.serviceCategory == null || r.serviceCategory === "trash_can")), today);
  const byDay = new Map<number, Map<string, any>>();
  for (const r of live) {
    const usual = usualCycleDate(r) || visitDay(r);
    if (!usual) continue;
    const wd = weekdayOf(usual);
    if (wd === 0) continue; // Monday to Saturday only
    const m = byDay.get(wd) || new Map<string, any>();
    if (!m.has(r.customerId || r.id)) m.set(r.customerId || r.id, r);
    byDay.set(wd, m);
  }
  if (byDay.size === 0) return null; // no route days yet: the owner places them by hand
  const zip = zipOf(address), town = townOf(address);
  const ranked = [...byDay.keys()].map(wd => {
    const list = [...(byDay.get(wd)?.values() || [])];
    return {
      wd, load: list.length,
      zip: zip ? list.filter(r => zipOf(r.address) === zip).length : 0,
      town: town ? list.filter(r => townOf(r.address) === town).length : 0,
    };
  }).sort((a, b) => b.zip - a.zip || b.town - a.town || a.load - b.load || a.wd - b.wd);
  const best = ranked[0];
  const reason = best.zip > 0 ? `same ZIP code as ${best.zip} customer${best.zip !== 1 ? "s" : ""} on that day`
    : best.town > 0 ? `same town as ${best.town} customer${best.town !== 1 ? "s" : ""} on that day` : "least busy route day";
  // First visit: the next such weekday after today, skipping holiday weeks.
  let first = ymd(utc(today) + (((best.wd - weekdayOf(today) + 7) % 7) || 7) * DAY_MS);
  for (let i = 0; i < 4 && holidays.some(h => mondayOf(h) === mondayOf(first)); i++) first = addWeeks(first, 1);
  // The cycle week: the week (of the repeat) most customers with the same
  // repeat are cleaned in. `gap` = weeks from the first visit to it.
  const n = cycleWeeks(opts.repeatFor ? opts.repeatFor(best.wd) : null);
  let usualCycle: string | null = null;
  if (n > 1) {
    const gaps = new Map<number, number>();
    for (const r of live) {
      if (cycleWeeks(r) !== n) continue;
      const usual = usualCycleDate(r) || visitDay(r);
      const gap = ((weeksBetween(first, usual) % n) + n) % n;
      gaps.set(gap, (gaps.get(gap) || 0) + 1);
    }
    const top = [...gaps.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    if (top && top[0] !== 0) {
      // The first visit stands in for the nearest cycle visit: the coming
      // one when it is at most half a cycle away (the next visit is then a
      // full cycle after it), else the one before (the next visit is the
      // coming cycle visit).
      const gap = top[0];
      usualCycle = addWeeks(first, 2 * gap <= n ? gap : gap - n);
    }
  }
  return { weekday: best.wd, scheduledDate: first, usualCycle, reason };
}

export const usualCycleTag = (date: string) => USUAL_CYCLE_TAG + date;
