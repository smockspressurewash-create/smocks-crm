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
import { trackJobWrite } from "./jobSync";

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
export const applyGuardedStatus = (jobId: string, status: string): Promise<any> =>
  trackJobWrite(jobId, (supabase as any).from("jobs").update({ status }).eq("id", jobId).not("status", "in", "(completed,cancelled)").select("id"));

// For local state: keep a finished job finished when a guarded status arrives.
export const mergeGuarded = (job: any, patch: Record<string, any>) => {
  const { rest, guardedStatus } = splitGuardedStatus(patch);
  const keep = guardedStatus && (job?.status === "completed" || job?.status === "cancelled");
  return keep ? { ...job, ...rest } : { ...job, ...patch };
};

// The job as the server has it right now (status, paid, finish time), or
// null when it can't be read (offline, slow). Used before a stop's
// follow-ups run, so a second device (or a phone showing an old screen)
// that taps Finish on a stop already finished elsewhere doesn't charge the
// card, text the next customer or book the next visit a second time.
// Also the cans-not-out fee state, so a second device can't charge it twice.
// A save the server refused: put the fields it changed back to what they
// were before, so the screen matches the server (owner report 2026-12-11: a
// stop showed done after "Failed to save", then went back to not done on the
// next refresh). A field edited again since then is left alone.
export const undoLocalChange = (current: any, before: any, patch: Record<string, any>) => {
  const shown = mergeGuarded(before, patch);
  const same = (a: any, b: any) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const out: any = { ...current };
  for (const k of Object.keys(patch || {})) if (same(current?.[k], shown[k])) out[k] = before?.[k];
  return out;
};

export const fetchServerJob = async (jobId: string, ms = 6000): Promise<{ status?: string; paymentStatus?: string; completedAt?: string | null; inconvenienceFeeCharged?: number | null; inconvenienceFeePendingConfirmation?: boolean | null; commLog?: any[] } | null> => {
  try {
    const read = (supabase as any).from("jobs").select("id,status,paymentStatus,completedAt,inconvenienceFeeCharged,inconvenienceFeePendingConfirmation,commLog").eq("id", jobId).limit(1);
    const r: any = await Promise.race([read, new Promise(res => setTimeout(() => res(null), ms))]);
    const row = Array.isArray(r?.data) ? r.data[0] : null;
    return row || null;
  } catch { return null; }
};

// True when the server already has this job finished.
export const finishedOnServer = (row: { status?: string } | null) => row?.status === "completed";

// True when the next visit of a repeating job is already booked on the
// server (same customer, day and kind of job), so finishing the same stop
// twice (double tap, two devices) never books it twice.
// BUG FIX (trash audit 2026-12-05):
// - it asked for a "title" column no migration creates; where the jobs table
//   has none, the read fails and this always said "not booked". It now reads
//   whole rows and compares titles only when both have one.
// - a trash can customer has one visit at a time: any open trash visit after
//   the finished one counts as booked, not only one on the exact date (a
//   leftover old stop finished late, or a visit moved for one time only,
//   gave a different date and booked a second visit).
export const nextVisitBookedOnServer = async (job: any, nextDate: string, ms = 6000): Promise<boolean> => {
  if (!job?.customerId || !nextDate) return false;
  try {
    const trash = job.serviceCategory === "trash_can";
    const from = String(job.scheduledDate || "").slice(0, 10);
    let read = (supabase as any).from("jobs").select("*").eq("customerId", job.customerId);
    read = trash && from ? read.eq("serviceCategory", "trash_can").gt("scheduledDate", from) : read.eq("scheduledDate", nextDate);
    const r: any = await Promise.race([read, new Promise(res => setTimeout(() => res(null), ms))]);
    const rows: any[] = Array.isArray(r?.data) ? r.data : [];
    const sameTitle = (x: any) => !x.title || !job.title || x.title === job.title;
    // (The exact-date read already matched the date; a trash visit only
    // counts while it is still to come.)
    return rows.some(x => x.id !== job.id && x.status !== "cancelled" && (x.serviceCategory || "") === (job.serviceCategory || "") && sameTitle(x)
      && (!(trash && from) || (x.status !== "completed" && !x.completedAt)));
  } catch { return false; }
};
