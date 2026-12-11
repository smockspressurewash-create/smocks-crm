// Next-visit booking and repairs for stops left in a wrong state.
//
// Owner report 2026-12-05: finished stops showed "in progress" again (finish
// time saved, status not), and stops from earlier days sat "in progress"
// with no finish time. Without a database change the app repairs them:
//   - a stop with a finish time but not marked done is marked done, and its
//     next visit is booked if it repeats and isn't booked yet;
//   - a stop from an earlier day that was started but never finished is
//     listed on the home page to mark done or move to the next route day
//     (nothing is charged and no one is texted).
import { supabase } from "./supabase";
import { computeNextRecurringDate } from "./recurrence";
import { nextVisitBase, uid, today } from "./utils";
import { tolerantJobWrite } from "./jobWrite";
import { nextVisitBookedOnServer } from "./jobStatusGuard";
import { trackJobWrite } from "./jobSync";

const OPEN = new Set(["in_progress", "scheduled"]);

// Finish time saved but not marked done.
export const isFinishedButOpen = (j: any): boolean => !!j?.completedAt && OPEN.has(j?.status);
// From an earlier day, started, never finished.
export const isStuckStop = (j: any, todayYmd: string = today()): boolean =>
  j?.status === "in_progress" && !j?.completedAt && !!j?.scheduledDate && String(j.scheduledDate).slice(0, 10) < todayYmd;

const sameVisitKind = (a: any, b: any) => (a.serviceCategory || "") === (b.serviceCategory || "") && (a.title || "") === (b.title || "");

// The next visit of a repeating job as a new row (visit-only fields cleared).
export const nextVisitRow = (j: any, nextDate: string): any => ({
  ...nextVisitBase(j), id: uid(), googleEventId: null, status: "scheduled", scheduledDate: nextDate, loggedHours: 0,
  clockInAt: null, arrivedAt: null, completedAt: null, lunchStartAt: null, signOff: null, photos: [], videos: [], commLog: [],
  checklist: (j.checklist || []).map((c: any) => ({ ...c, done: false })),
  preChecklist: (j.preChecklist || []).map((c: any) => ({ ...c, done: false })),
  duringChecklist: (j.duringChecklist || []).map((c: any) => ({ ...c, done: false })),
  postChecklist: (j.postChecklist || []).map((c: any) => ({ ...c, done: false })),
  paymentStatus: undefined, amountCollected: undefined, paymentType: undefined, invoiceSentAt: undefined, pipelineStage: undefined,
});

// Books the next visit of a finished repeating job unless it's already
// booked (in this device's jobs or on the server). Never books twice.
type BookResult = { result: "booked" | "exists" | "failed" | "not-repeating"; date?: string; error?: string };
export async function bookNextVisit(j: any, localJobs: any[], addLocal?: (row: any) => void): Promise<BookResult> {
  if (!j?.isRecurring) return { result: "not-repeating" };
  const nextDate = computeNextRecurringDate(j, j.scheduledDate);
  return bookNextVisitOn(j, nextDate, localJobs, addLocal);
}

// Same, on a date the caller picked (the catch-up sweep books the first
// repeat from today on, never one already in the past).
export async function bookNextVisitOn(j: any, nextDate: string, localJobs: any[], addLocal?: (row: any) => void): Promise<BookResult> {
  if (!j?.isRecurring) return { result: "not-repeating" };
  if (!nextDate || nextDate <= String(j.scheduledDate || "")) return { result: "failed", error: "no next date" };
  const here = (localJobs || []).some((x: any) => x.id !== j.id && x.customerId === j.customerId && x.scheduledDate === nextDate && x.status !== "cancelled" && sameVisitKind(x, j));
  if (here || await nextVisitBookedOnServer(j, nextDate)) return { result: "exists", date: nextDate };
  const row = nextVisitRow(j, nextDate);
  const r = await tolerantJobWrite(row, x => (supabase as any).from("jobs").insert(x).select("id"));
  if (r?.error || !Array.isArray(r?.data) || r.data.length === 0) return { result: "failed", date: nextDate, error: r?.error?.message || "the server didn't confirm it" };
  // Shown only once the server has it (owner report 2026-12-11, "failed to
  // save" on two Friday stops): a visit put on screen before a save that
  // then failed stayed there with an id the server never had, so finishing
  // it on its day matched 0 rows ("the server didn't confirm the update")
  // while the scheduler's real copy of that visit stayed open.
  addLocal?.(row);
  return { result: "booked", date: nextDate };
}

// Marks a stop that has a finish time as done, only if the server still has
// it open (two devices can't do it twice), then books its next visit.
export async function repairFinishedStop(j: any, localJobs: any[], setJobs?: (fn: (prev: any[]) => any[]) => void): Promise<boolean> {
  const r: any = await trackJobWrite(j.id, (supabase as any).from("jobs").update({ status: "completed", clockInAt: null })
    .eq("id", j.id).in("status", ["in_progress", "scheduled"]).not("completedAt", "is", null).select("id"));
  if (r?.error) return false;
  setJobs?.(prev => prev.map((x: any) => x.id === j.id ? { ...x, status: "completed", clockInAt: null } : x));
  if (Array.isArray(r?.data) && r.data.length > 0) await bookNextVisit({ ...j, status: "completed" }, localJobs, row => setJobs?.(prev => prev.some((x: any) => x.id === row.id) ? prev : [...prev, row]));
  return true;
}

// The visit's next route day on or after today (its repeat cycle, or the
// same weekday for a one-time job).
export const nextRouteDay = (j: any, todayYmd: string = today()): string => {
  let d = String(j?.scheduledDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return todayYmd;
  if (j?.isRecurring) {
    for (let i = 0; i < 400 && d < todayYmd; i++) { const n = computeNextRecurringDate(j, d); if (!n || n <= d) break; d = n; }
    if (d >= todayYmd) return d;
  }
  const t = new Date(todayYmd + "T12:00:00"); const want = new Date(d + "T12:00:00").getDay();
  t.setDate(t.getDate() + ((want - t.getDay() + 7) % 7));
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
};

// For the catch-up sweep: does the server have any later trash visit for
// this customer (open, done or cancelled)? null when the read failed — the
// sweep then books nothing rather than risk a second visit.
export async function laterTrashVisitOnServer(j: any, ms = 8000): Promise<boolean | null> {
  try {
    const read = (supabase as any).from("jobs").select("id,status").eq("customerId", j.customerId)
      .eq("serviceCategory", "trash_can").gt("scheduledDate", String(j.scheduledDate || "").slice(0, 10));
    const r: any = await Promise.race([read, new Promise(res => setTimeout(() => res(null), ms))]);
    if (!r || r.error || !Array.isArray(r.data)) return null;
    return r.data.some((x: any) => x.id !== j.id);
  } catch { return null; }
}
