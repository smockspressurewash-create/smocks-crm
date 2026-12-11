// Locked trash can stops (owner report 2026-12-11: "whenever he changes his
// schedule or locks it, it actually stays locked"). A stop's place in a day's
// route is its saved time. A lock now remembers that time and the weekday,
// so nothing automatic can move the stop: when a locked stop's time goes
// missing, it gets its locked time back, and a new stop is never put in front
// of a locked first stop or behind a locked last stop.
//
// settings.trashRouteLocks[customerId] is `true` (old locks, no time yet) or
// { time: "HH:MM", wd: 0-6 }.

export type RouteLock = true | { time: string; wd: number };
export type RouteLocks = Record<string, RouteLock>;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const weekdayOf = (ymd: string): number => new Date(String(ymd).slice(0, 10) + "T12:00:00").getDay();
const hasTime = (t: any) => HHMM.test(String(t || ""));

export const isLockedCustomer = (locks: RouteLocks | undefined, customerId?: string): boolean => !!(customerId && locks && locks[customerId]);

// The lock value for a stop: its saved time and weekday when it has a time.
export const lockFor = (job: { scheduledTime?: string; scheduledDate?: string }): RouteLock =>
  hasTime(job?.scheduledTime) && job?.scheduledDate ? { time: String(job.scheduledTime), wd: weekdayOf(job.scheduledDate) } : true;

// Locks after the owner locks or unlocks some stops.
export function setLocksFor(locks: RouteLocks | undefined, jobs: Array<{ customerId?: string; scheduledTime?: string; scheduledDate?: string }>, on: boolean): RouteLocks {
  const next: RouteLocks = { ...(locks || {}) };
  for (const j of jobs) {
    if (!j?.customerId) continue;
    if (on) next[j.customerId] = lockFor(j); else delete next[j.customerId];
  }
  return next;
}

// After "Save this order" or "Optimize": locked stops keep their lock, with
// the newly saved time. Unlocked stops stay unlocked.
export function relockSaved(locks: RouteLocks | undefined, saved: Array<{ customerId?: string; scheduledTime?: string; scheduledDate?: string }>): RouteLocks {
  const next: RouteLocks = { ...(locks || {}) };
  for (const j of saved) if (j?.customerId && next[j.customerId]) next[j.customerId] = lockFor(j);
  return next;
}

// Locked stops (today on) whose time went missing, with the time to put back.
// Only on the locked weekday: a stop moved to another day has no spot there.
export function lockedTimesToRestore<T extends { id: string; customerId?: string; scheduledTime?: string; scheduledDate?: string; status?: string; serviceCategory?: string }>(
  jobs: T[], locks: RouteLocks | undefined, todayYmd: string,
): Array<{ id: string; scheduledTime: string }> {
  if (!locks) return [];
  const out: Array<{ id: string; scheduledTime: string }> = [];
  for (const j of jobs) {
    if (j?.serviceCategory !== "trash_can" || j.status !== "scheduled" || hasTime(j.scheduledTime)) continue;
    if (!j.scheduledDate || String(j.scheduledDate).slice(0, 10) < todayYmd) continue;
    const lock = j.customerId ? locks[j.customerId] : undefined;
    if (!lock || lock === true || !hasTime(lock.time) || lock.wd !== weekdayOf(j.scheduledDate)) continue;
    out.push({ id: j.id, scheduledTime: lock.time });
  }
  return out;
}
