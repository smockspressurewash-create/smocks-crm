// node scripts/e2e/trash-audit-calendar.mjs [--old]
// Trash can audit: Google Calendar follows a trash visit that moved. The
// calendar check (src/lib/calendarSync.ts reconcileGoogleCalendar) runs
// against a fake Google Calendar and a fake Supabase on a fixed clock
// (Saturday 2026-12-05, America/New_York). Synthetic data only.
import { load, check, done, OLD, fakeSupabase, setClock } from "./trash-audit-lib.mjs";

process.env.TZ = "America/New_York";
setClock("2026-12-05T15:00:00Z");

const cal = await load(`export { reconcileGoogleCalendar } from "./src/lib/calendarSync.ts";`);

// ── Fake Google Calendar ──────────────────────────────────────────────────
let events = [], updated = [], deleted = [], created = [], listed = [];
globalThis.__fakes.messaging = { getFreshOwnerGoogleToken: async () => "token-demo", twilioSend: async () => ({}), logOutboundSmsToInbox: async () => ({}), sendEmail: async () => ({}) };
globalThis.__fakes.googleApi = {
  listGCalEventsRange: async (_t, timeMin, timeMax) => { listed.push({ timeMin, timeMax }); return events.filter(e => e.start.dateTime >= timeMin && e.start.dateTime <= timeMax).map(e => ({ ...e })); },
  updateGCalEvent: async (_t, id, patch) => { updated.push({ id, ...patch }); return {}; },
  deleteGCalEvent: async (_t, id) => { deleted.push(id); return {}; },
  createGCalEvent: async (_t, ev) => { created.push(ev); return "ev-new-" + created.length; },
};
globalThis.__fakes.supabase = fakeSupabase(c => (c.ops.some(o => o[0] === "update") ? { data: [{ id: "x" }], error: null } : { data: [], error: null })).client;

const ev = (id, jobId, localStart) => ({ id, status: "confirmed", summary: "Demo Customer — Trash Can Cleaning", location: "1 Demo Ln, York, PA 17402",
  start: { dateTime: new Date(localStart).toISOString() }, end: { dateTime: new Date(new Date(localStart).getTime() + 30 * 60000).toISOString() },
  extendedProperties: { private: { crmJobId: jobId } } });
const Q = { serviceCategory: "trash_can", isRecurring: true, recurringMode: "weeks", recurringInterval: 13, recurringFreq: "quarterly", dayAssignmentConfirmed: true };
const customers = [{ id: "cust-a", firstName: "Demo", lastName: "Customer" }];
const jobs = [
  // Missed on Thu 12-03; the scheduler moved the job to its next visit Thu 2027-03-04. Its event is still on 12-03.
  { id: "job-rolled", customerId: "cust-a", address: "1 Demo Ln, York, PA 17402", scheduledDate: "2027-03-04", scheduledTime: "09:40", status: "scheduled", googleEventId: "ev-rolled", ...Q },
  // Finished on Fri 11-20: its event is history and stays.
  { id: "job-done", customerId: "cust-a", address: "1 Demo Ln, York, PA 17402", scheduledDate: "2026-11-20", scheduledTime: "10:00", status: "completed", completedAt: "2026-11-20T15:30:00Z", googleEventId: "ev-done", ...Q },
  // Cancelled visit of Thu 11-12 (customer away): its past event is history.
  { id: "job-cancelled", customerId: "cust-a", address: "1 Demo Ln, York, PA 17402", scheduledDate: "2026-11-12", scheduledTime: "09:40", status: "cancelled", googleEventId: "ev-cancelled", ...Q },
];
events = [ev("ev-rolled", "job-rolled", "2026-12-03T09:40:00"), ev("ev-done", "job-done", "2026-11-20T10:00:00"), ev("ev-cancelled", "job-cancelled", "2026-11-12T09:40:00"),
  // A past event whose job was deleted from the CRM (not in the tab, not on the server).
  ev("ev-deleted-job", "job-gone", "2026-10-29T09:40:00")];

const out = await cal.reconcileGoogleCalendar({ jobs, customers, employees: [], settings: { googleConnected: true }, minGapMs: 0 });
const moved = updated.find(u => u.id === "ev-rolled");
check("G1", "a trash visit the scheduler moved from Thu 12-03 to Thu 2027-03-04: its calendar event moves to 03-04 at 9:40 (not left on the old day)",
  !!moved && new Date(moved.start).toISOString() === new Date("2027-03-04T09:40:00").toISOString(), { listed, updated, out });
check("G2", "no second event is made for it, and nothing is deleted", created.length === 0 && deleted.length === 0, { created, deleted });
check("G3", "the event of a visit finished on 11-20 is left as it is (history)", !updated.some(u => u.id === "ev-done") && !deleted.includes("ev-done"), { updated, deleted });
check("G4", "past events of a cancelled visit (11-12) and of a job deleted from the CRM (10-29) are left as they are (history)",
  !deleted.includes("ev-cancelled") && !deleted.includes("ev-deleted-job") && !updated.some(u => u.id === "ev-cancelled" || u.id === "ev-deleted-job"), { updated, deleted });

if (OLD) console.log("\n(old code: the failing checks are the audit's findings)");
done();
