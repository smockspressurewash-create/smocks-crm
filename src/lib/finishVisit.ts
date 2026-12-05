// What finishing a stop saves, and booking a repeating job's next visit.
//
// Trash can audit (2026-12-05): "finishing must behave the same from every
// screen". The home page (My Work) and the crew app booked the next visit;
// the Jobs page did only from its Complete button (not a swipe or a bulk
// status change), and the Crew page never did; it also saved no finish time
// (so an old copy of the stop could flip it back) and charged no card. Those
// screens now use these helpers; the home page and crew app can switch to
// them as well (see the audit).
import type { Job } from "../types";
import { supabase } from "./supabase";
import { computeNextRecurringDate } from "./recurrence";
import { buildNextVisit, nextVisitDate } from "./trashVisits";
import { tolerantJobWrite } from "./jobWrite";
import { nextVisitBookedOnServer } from "./jobStatusGuard";
import { stripLegacyJobFields, uid, localDateStr } from "./utils";

// The fields a finish saves: completed, the finish time (which also keeps an
// old copy of the job from flipping it back, migration 0109), and hours if
// the clock was running.
export function finishPatch(job: any, now = Date.now()): Partial<Job> & Record<string, any> {
  const patch: Record<string, any> = { status: "completed", completedAt: new Date(now).toISOString() };
  if (job?.clockInAt) {
    patch.clockInAt = null;
    patch.loggedHours = Math.round(((Number(job.loggedHours) || 0) + (now - Number(job.clockInAt)) / 3600000) * 100) / 100;
  }
  return patch;
}

// True when this tab already has the next visit (same customer and kind; for
// a trash can customer, any open visit after this one).
export function nextVisitInList(job: any, nextDate: string, jobs: any[] = []): boolean {
  const trash = job?.serviceCategory === "trash_can";
  const from = String(job?.scheduledDate || "").slice(0, 10);
  return jobs.some((x: any) => x && x.id !== job.id && x.customerId === job.customerId && x.status !== "cancelled"
    && (x.serviceCategory || "") === (job.serviceCategory || "")
    && (trash ? x.status !== "completed" && !x.completedAt && String(x.scheduledDate || "").slice(0, 10) > from
      : x.scheduledDate === nextDate && (x.title || "") === (job.title || "")));
}

// Books the next visit of a repeating job that was just finished, once: not
// when this tab or the server already has it. The new visit is a clean copy
// (lib/trashVisits.ts buildNextVisit). Returns what happened.
export async function bookNextVisit(opts: {
  job: any; jobs?: any[]; setJobs?: (fn: (prev: any[]) => any[]) => void;
  toast?: (msg: string, color?: string) => void; ownerId?: string;
}): Promise<{ result: "none" | "exists" | "booked" | "failed"; nextDate?: string }> {
  const { job, jobs = [], setJobs, toast, ownerId } = opts;
  if (!job?.isRecurring || !job.scheduledDate) return { result: "none" };
  // A trash can visit finished late (a weekly stop closed days after) gets
  // its next repeat from today on, as the scheduler's catch-up books it;
  // other jobs keep the next date counted from this visit.
  const nextDate = job.serviceCategory === "trash_can" ? nextVisitDate(job, localDateStr()) : computeNextRecurringDate(job, job.scheduledDate);
  if (!nextDate || nextDate <= String(job.scheduledDate).slice(0, 10)) return { result: "none" };
  if (nextVisitInList(job, nextDate, jobs) || await nextVisitBookedOnServer(job, nextDate)) {
    toast?.(`Next visit already booked ✓`, "green");
    return { result: "exists", nextDate };
  }
  const row: any = buildNextVisit(stripLegacyJobFields(job), nextDate, uid());
  if (ownerId && !row.owner_id) row.owner_id = ownerId;
  setJobs?.(prev => [...prev, row]);
  const r: any = await tolerantJobWrite(row, x => (supabase as any).from("jobs").insert(x).select("id"));
  if (r?.error || !Array.isArray(r?.data) || r.data.length === 0) {
    // Not saved: take it back off this screen, so no other save sends it
    // later next to the one the scheduler books.
    setJobs?.(prev => prev.filter(x => x?.id !== row.id));
    toast?.(`Finished ✓ — but the next visit didn't save${r?.error?.message ? ": " + r.error.message : ""}.${job.serviceCategory === "trash_can" ? " It will be booked automatically within a few minutes." : ` Add it for ${nextDate} on the Jobs page.`}`, "yellow");
    return { result: "failed", nextDate };
  }
  toast?.(`Next visit booked for ${nextDate} ✓`, "green");
  return { result: "booked", nextDate };
}
