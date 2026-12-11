// node scripts/e2e/owner-save-refused.mjs
// Owner report 2026-12-11: finishing two Friday trash stops gave "Failed to
// save", the stop showed done, then came back not done after a refresh.
// 1) A next visit whose save failed must not stay on screen (its id is not on
//    the server, so finishing it on its day matches 0 rows).
// 2) A save the server refuses is taken back off the screen, so the stop
//    doesn't look done until the next refresh. Demo data only.
import { load, check, done, fakeTables, setClock, realClock } from "./trash-audit-lib.mjs";
const lib = await load(`export { bookNextVisitOn } from "./src/lib/stopRepair.ts"; export { undoLocalChange, mergeGuarded } from "./src/lib/jobStatusGuard.ts";`);
setClock("2026-12-11T15:00:00Z");
const fri = "2026-12-04", nextFri = "2026-12-11";
const last = { id: "demo-last", owner_id: "demo-owner", customerId: "demo-cust", serviceCategory: "trash_can", title: "Trash cans", isRecurring: true, recurringFreq: "weekly", scheduledDate: fri, status: "completed", completedAt: fri + "T15:00:00Z" };

// Insert refused (fake: every insert errors).
{
  const db = fakeTables({ jobs: [last] });
  const realFrom = db.client.from;
  globalThis.__fakes.supabase = { ...db.client, from: t => { const q = realFrom(t); return new Proxy(q, { get: (o, k) => k === "insert" ? () => ({ select: async () => ({ data: null, error: { message: "demo refusal" } }) }) : o[k] }); } };
  const shown = [];
  const r = await lib.bookNextVisitOn(last, nextFri, [last], row => shown.push(row));
  check("S1", "failed next-visit save is not put on screen", r.result === "failed" && shown.length === 0, { r, shown });
}
// Insert saved.
{
  const db = fakeTables({ jobs: [last] });
  globalThis.__fakes.supabase = db.client;
  const shown = [];
  const r = await lib.bookNextVisitOn(last, nextFri, [last], row => shown.push(row));
  const onServer = db.t.jobs.some(j => j.id === shown[0]?.id);
  check("S2", "saved next visit is shown, with an id the server has", r.result === "booked" && shown.length === 1 && onServer, { r, shown: shown.map(x => x.id) });
}
// Refused finish is taken back on screen.
{
  const open = { id: "demo-stop", status: "in_progress", completedAt: null, clockInAt: 1, loggedHours: 0, notes: "gate" };
  const patch = { status: "completed", completedAt: "2026-12-11T15:00:00Z", clockInAt: null, loggedHours: 0.5 };
  const shown = lib.mergeGuarded(open, patch);
  const back = lib.undoLocalChange(shown, open, patch);
  check("S3", "refused finish shows the stop open again", back.status === "in_progress" && back.completedAt === null && back.clockInAt === 1 && back.loggedHours === 0 && back.notes === "gate", back);
  const editedSince = { ...shown, loggedHours: 2 };
  const back2 = lib.undoLocalChange(editedSince, open, patch);
  check("S4", "a field edited again since is left alone", back2.loggedHours === 2 && back2.status === "in_progress", back2);
}
realClock();
done();
