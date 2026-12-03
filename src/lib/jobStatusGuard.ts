// A finished job can't be flipped back by an old copy of it.
//
// Owner report (2026-12-03): finished stops came back as "in progress". An
// "I'm here" / start-job save carries status "in_progress"; when an older
// copy of the job sends it after the job was finished (stale screen, second
// device, offline replay), it overwrote the finished status. Such a status
// is now sent on its own, and only applied if the job isn't completed or
// cancelled on the server. Reopening on purpose (status + completedAt: null,
// as the Jobs page does) is sent as is. Migration 0109 does the same check in
// the database.
import { supabase } from "./supabase";

export function splitGuardedStatus(patch: Record<string, any>): { rest: Record<string, any>; guardedStatus: string | null } {
  const st = patch?.status;
  const deliberateReopen = Object.prototype.hasOwnProperty.call(patch || {}, "completedAt") && patch.completedAt === null;
  if ((st === "in_progress" || st === "scheduled") && !deliberateReopen) {
    const { status: _s, ...rest } = patch;
    return { rest, guardedStatus: st };
  }
  return { rest: patch, guardedStatus: null };
}

// Sets the status only when the job isn't already finished or cancelled.
export const applyGuardedStatus = (jobId: string, status: string) =>
  (supabase as any).from("jobs").update({ status }).eq("id", jobId).not("status", "in", "(completed,cancelled)").select("id");

// For local state: keep a finished job finished when a guarded status arrives.
export const mergeGuarded = (job: any, patch: Record<string, any>) => {
  const { rest, guardedStatus } = splitGuardedStatus(patch);
  const keep = guardedStatus && (job?.status === "completed" || job?.status === "cancelled");
  return keep ? { ...job, ...rest } : { ...job, ...patch };
};
