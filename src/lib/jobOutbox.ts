// Job changes saved while the phone has no signal, sent when it's back.
//
// Owner report 2026-12-05: finished stops "un-marked" themselves. On a weak
// signal the Finish save failed, the screen still showed the stop done, and
// the next refresh put the server's "in progress" copy back (the background
// save had already sent the finish time on its own, which is how stops ended
// up "in progress" with a finish time). Now a save that fails for lack of
// signal is kept on the phone (localStorage, survives a reload) and sent
// again every few seconds until it lands; until then the screen keeps this
// phone's copy of that job (lib/jobSync.ts). A start / arrival status is
// still sent guarded (lib/jobStatusGuard.ts), so a late replay can't undo a
// finish made elsewhere.
import { supabase } from "./supabase";
import { getPendingJobPatches, clearPendingJobPatch, queueOfflineJobPatch } from "./utils";
import { splitGuardedStatus, applyGuardedStatus, mergeGuarded } from "./jobStatusGuard";
import { noteJobWriteStart, noteJobWriteEnd } from "./jobSync";

const held = new Set<string>();
const hold = (id: string) => { if (id && !held.has(id)) { held.add(id); noteJobWriteStart(id); } };
const release = (id: string) => { if (held.delete(id)) noteJobWriteEnd(id); };
// After a reload, jobs with a change still waiting keep this phone's copy.
try { getPendingJobPatches().forEach(p => hold(p.jobId)); } catch { /* no storage */ }

// True when a save failed because the request never got an answer (no
// signal, timeout, server down) rather than being refused.
export const isNetworkFailure = (r: any): boolean => {
  if (r == null) return true;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const status = Number(r?.status);
  if (r?.error && (status === 0 || status >= 500)) return true;
  const msg = String(r?.error?.message ?? r?.message ?? "");
  return /failed to fetch|fetcherror|networkerror|network request failed|load failed|timed out|timeout|aborted|internet/i.test(msg);
};

// Keeps a change on this phone. False when it couldn't be kept (storage
// full) — the caller then reports the save as failed.
export const queueJobPatch = (jobId: string, patch: Record<string, any>): boolean => {
  queueOfflineJobPatch(jobId, patch);
  let kept = false;
  try { kept = getPendingJobPatches().some(p => p.jobId === jobId); } catch { kept = false; }
  if (kept) hold(jobId);
  return kept;
};

export const pendingJobPatchCount = (): number => { try { return getPendingJobPatches().length; } catch { return 0; } };

// This phone's jobs with every waiting change applied (for the screen).
export const withPendingPatches = <T extends { id: string }>(jobs: T[]): T[] => {
  let pending: { jobId: string; patch: Record<string, any> }[] = [];
  try { pending = getPendingJobPatches() as any; } catch { return jobs; }
  if (pending.length === 0) return jobs;
  const byId = new Map(pending.map(p => [p.jobId, p.patch]));
  let changed = false;
  const out = jobs.map(j => {
    const p = byId.get(j.id);
    if (!p) return j;
    const next = mergeGuarded(j, p);
    const same = Object.keys(p).every(k => JSON.stringify((j as any)[k] ?? null) === JSON.stringify((next as any)[k] ?? null));
    if (same) return j;
    changed = true;
    return next as T;
  });
  return changed ? out : jobs;
};

const withTimeout = <T,>(p: PromiseLike<T>, ms: number): Promise<T> =>
  Promise.race([Promise.resolve(p), new Promise<T>((_, rej) => setTimeout(() => rej(new Error("timed out")), ms))]);

let flushing = false;
// Sends every waiting change. A change the server refuses (not a signal
// problem) is dropped and counted in `refused`.
export async function flushJobOutbox(): Promise<{ sent: number; refused: number; left: number }> {
  if (flushing) return { sent: 0, refused: 0, left: pendingJobPatchCount() };
  flushing = true;
  let sent = 0, refused = 0;
  try {
    for (const p of getPendingJobPatches() as { jobId: string; patch: Record<string, any> }[]) {
      try {
        const { rest, guardedStatus } = splitGuardedStatus(p.patch);
        if (Object.keys(rest).length > 0) {
          const res: any = await withTimeout((supabase as any).from("jobs").update(rest).eq("id", p.jobId).select("id"), 20000);
          if (res?.error) {
            if (isNetworkFailure(res)) continue;
            clearPendingJobPatch(p.jobId); release(p.jobId); refused++; continue;
          }
          if (!Array.isArray(res?.data) || res.data.length === 0) { clearPendingJobPatch(p.jobId); release(p.jobId); refused++; continue; }
        }
        if (guardedStatus) {
          const g: any = await withTimeout(applyGuardedStatus(p.jobId, guardedStatus), 20000);
          if (g?.error && isNetworkFailure(g)) continue;
        }
        clearPendingJobPatch(p.jobId); release(p.jobId); sent++;
      } catch { /* still no signal — try again next time */ }
    }
  } finally { flushing = false; }
  return { sent, refused, left: pendingJobPatchCount() };
}
