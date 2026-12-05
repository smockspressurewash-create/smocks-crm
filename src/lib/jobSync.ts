// Keeps this device's own job changes on screen until the server has them.
//
// BUG FIX (owner report 2026-12-05: "he's done 4 stops out of 5 and it
// un-marks stops"). A background refresh that left before a stop was
// finished (weak signal, big download) could land after it and put the old
// "not done" copy back on screen once a 15-second hold ran out; the 30s
// background save then wrote that old copy's empty finish time back to the
// server. Now every refresh remembers when it left: a job changed on this
// device after that moment, or with a save still on its way, keeps this
// device's copy, and App drops a refresh older than one already applied.
// Reproduced in scripts/e2e/route-day.cjs (production build).

const pending = new Map<string, number>();   // job id -> saves on their way
const lastLocal = new Map<string, number>(); // job id -> last change made on this device (edit, or a save landing)

export const noteJobEdit = (id: string, at: number = Date.now()): void => {
  if (id) lastLocal.set(id, Math.max(lastLocal.get(id) || 0, at));
};
export const noteJobWriteStart = (id: string): void => {
  if (!id) return;
  pending.set(id, (pending.get(id) || 0) + 1);
  noteJobEdit(id);
};
export const noteJobWriteEnd = (id: string): void => {
  if (!id) return;
  const n = (pending.get(id) || 1) - 1;
  if (n > 0) pending.set(id, n); else pending.delete(id);
  noteJobEdit(id);
};
// Wraps a save of one job so refreshes leave this device's copy alone until
// it has landed.
export function trackJobWrite<T>(id: string, p: PromiseLike<T>): Promise<T> {
  noteJobWriteStart(id);
  return Promise.resolve(p).finally(() => noteJobWriteEnd(id));
}
export const pendingJobWrites = (): number => { let n = 0; pending.forEach(v => { n += v; }); return n; };

// True when a refresh that left at `fetchStartedAt` can be older than this
// device's copy of the job, so the copy on screen stays.
export const keepLocalJob = (id: string, fetchStartedAt: number, maxAgeMs = 5 * 60 * 1000): boolean => {
  if ((pending.get(id) || 0) > 0) return true;
  const t = lastLocal.get(id) || 0;
  return t > 0 && t >= fetchStartedAt - 250 && Date.now() - t < maxAgeMs;
};

// For tests.
export const __resetJobSync = (): void => { pending.clear(); lastLocal.clear(); };
