// node scripts/e2e/trash-audit-dates.mjs [--old]
// Trash can audit: repeat dates (quarterly = every 13 weeks, across daylight
// saving and the new year, app and scheduler agreeing), the one-time-move
// anchor (usual-cycle tag) both ways, the trash day picker, the next visit's
// copy of a finished one, and Skip. Synthetic data only.
import { load, check, done, OLD } from "./trash-audit-lib.mjs";

process.env.TZ = "America/New_York"; // the owner's time zone (browser side)

const app = await load(`export * from "./src/lib/utils.ts"; export { skipVisitPlan } from "./src/lib/skipVisit.ts";`);
const server = await load(`export { nextRepeatDate } from "./functions/api/_lib/trashDayTexts.ts";`, "neutral");

const Q = { isRecurring: true, recurringMode: "weeks", recurringInterval: 13, recurringFreq: "quarterly", serviceCategory: "trash_can" };
const job = (date, extra = {}) => ({ id: "v-" + date, customerId: "cust-a", status: "scheduled", scheduledDate: date, ...Q, ...extra });
const nextOf = (j, from) => app.computeNextRecurringDate(j, from || j.scheduledDate);
const wd = d => new Date(d + "T12:00:00Z").getUTCDay();
const gap = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000);

// ── 13-week math ───────────────────────────────────────────────────────────
check("D1", "quarterly visit Thu 2026-12-03 repeats Thu 2027-03-04 (over the new year)", nextOf(job("2026-12-03")) === "2027-03-04", nextOf(job("2026-12-03")));
check("D2", "over the spring clock change (2027-03-14): Thu 2027-02-25 -> Thu 2027-05-27, Thu 2027-03-11 -> Thu 2027-06-10",
  nextOf(job("2027-02-25")) === "2027-05-27" && nextOf(job("2027-03-11")) === "2027-06-10", [nextOf(job("2027-02-25")), nextOf(job("2027-03-11"))]);
check("D3", "over the fall clock change (2026-11-01): Thu 2026-09-03 -> Thu 2026-12-03, Sat 2026-10-31 -> Sat 2027-01-30",
  nextOf(job("2026-09-03")) === "2026-12-03" && nextOf(job("2026-10-31")) === "2027-01-30", [nextOf(job("2026-09-03")), nextOf(job("2026-10-31"))]);
{
  let d = "2026-12-02", ok = true; const seen = [d];
  for (let i = 0; i < 8; i++) { const n = nextOf(job(d)); ok = ok && gap(d, n) === 91 && wd(n) === 3; d = n; seen.push(d); }
  check("D4", "two years of quarterly repeats from Wed 2026-12-02: always 91 days apart, always a Wednesday", ok, seen);
}
{
  // The scheduler (UTC) and the app (the owner's browser, Eastern) must give the same dates.
  const modes = [Q, { isRecurring: true, recurringMode: "weekdays", recurringWeekdays: [4] }, { isRecurring: true, recurringMode: "weeks", recurringInterval: 4 }, { isRecurring: true, recurringMode: "preset", recurringFreq: "monthly" }];
  const bad = [];
  for (let i = 0; i < 400; i++) {
    const d = new Date(Date.UTC(2026, 0, 1) + i * 86400000 * 1.7).toISOString().slice(0, 10);
    for (const m of modes) { const j = { ...m, scheduledDate: d }; const a = nextOf(j, d), s = server.nextRepeatDate(j, d); if (a !== s) bad.push({ d, m: m.recurringMode, a, s }); }
  }
  check("D5", "app and scheduler compute the same next date (1,600 dates and repeat kinds, 2026-2028)", bad.length === 0, bad.slice(0, 5));
}

// ── One-time move: repeats keep counting from the usual date ───────────────
{
  const later = job("2026-12-11", { tags: ["usual-cycle:2026-12-04"] }); // usual Fri Dec 4, done Fri Dec 11 this time
  check("D6", "visit moved later (usual Fri 12-04, done Fri 12-11): next visit Fri 2027-03-05 (app and scheduler)",
    nextOf(later) === "2027-03-05" && server.nextRepeatDate(later, later.scheduledDate) === "2027-03-05", [nextOf(later), server.nextRepeatDate(later, later.scheduledDate)]);
  const earlier = job("2026-12-08", { tags: ["usual-cycle:2026-12-10"] }); // usual Thu Dec 10, done Tue Dec 8 this time
  check("D7", "visit moved EARLIER (usual Thu 12-10, done Tue 12-08): next visit is the usual Thu 2027-03-11, not Tue 03-09", nextOf(earlier) === "2027-03-11", nextOf(earlier));
  check("D8", "the scheduler agrees for the visit moved earlier (texts go out for 2027-03-11)", server.nextRepeatDate(earlier, earlier.scheduledDate) === "2027-03-11", server.nextRepeatDate(earlier, earlier.scheduledDate));
  const plain = job("2026-12-03", { tags: ["usual-cycle:2026-12-03"] });
  check("D9", "an anchor equal to the visit's own date changes nothing (2027-03-04)", nextOf(plain) === "2027-03-04", nextOf(plain));
}

// ── Trash day picker ───────────────────────────────────────────────────────
{
  const p = app.trashDayPatch(job("2027-03-04"), 5, "2026-12-05"); // Thu -> Friday
  check("D10", "trash day Thursday -> Friday on an upcoming visit: Fri 2027-03-05, no one-time tag", p.scheduledDate === "2027-03-05" && !p.tags, p);
  const ny = app.trashDayPatch(job("2026-12-31"), 5, "2026-12-05");
  check("D11", "picker over the new year: Thu 2026-12-31 -> Fri 2027-01-01 (same Mon-Sun week)", ny.scheduledDate === "2027-01-01", ny);
  const missed = app.trashDayPatch(job("2026-12-03"), 5, "2026-12-05"); // a missed Thursday, today is Saturday
  const moved = { ...job("2026-12-03"), ...missed };
  check("D12", "missed Thu 12-03 moved to Friday on Sat 12-05: Fri 12-11 this time, cycle kept (tag usual-cycle:2026-12-04, next 2027-03-05)",
    missed.scheduledDate === "2026-12-11" && (missed.tags || []).includes("usual-cycle:2026-12-04") && nextOf(moved) === "2027-03-05", { missed, next: nextOf(moved) });
}

// ── The next visit's copy of a finished one (every Finish uses nextVisitBase) ─
{
  const finished = job("2026-12-03", {
    status: "completed", completedAt: "2026-12-03T15:00:00Z", amount: 31.8, tax: 1.8, taxRate: 6, discounts: [{ type: "amount", value: 2, title: "Neighbor" }],
    cansCount: 3, notes: "Cans behind the garage", crew: ["emp-1"], scheduledTime: "09:30", dayAssignmentConfirmed: true,
    tags: ["usual-cycle:2026-12-02", "Card failed", "Problem", "VIP"], paymentStatus: "Paid", paymentType: "Card", amountCollected: 31.8, pipelineStage: "paid",
    invoiceSentAt: "2026-12-03", googleEventId: "ev-old", crewGoogleEventIds: { "emp-1": "crew-ev-old" }, cancelReason: "x", inconvenienceFeeCharged: 15.9,
  });
  const b = app.nextVisitBase(finished);
  const kept = b.amount === 31.8 && b.tax === 1.8 && b.taxRate === 6 && b.discounts?.[0]?.value === 2 && b.cansCount === 3 && b.notes === "Cans behind the garage"
    && b.crew?.[0] === "emp-1" && b.scheduledTime === "09:30" && b.recurringInterval === 13 && b.recurringMode === "weeks" && b.dayAssignmentConfirmed === true;
  check("D13", "next visit keeps price, tax, discount, cans, notes, crew, time, repeat and route day", kept, b);
  const tags = b.tags || [];
  check("D14", "next visit drops this visit's one-time tags (usual-cycle, Card failed, Problem) and keeps the customer's own (VIP)",
    tags.length === 1 && tags[0] === "VIP", tags);
  const cleared = !b.paymentStatus && !b.paymentType && !b.amountCollected && !b.pipelineStage && !b.invoiceSentAt && !b.cancelReason && !b.inconvenienceFeeCharged
    && (b.crewGoogleEventIds === undefined || Object.keys(b.crewGoogleEventIds).length === 0);
  check("D15", "next visit is not paid / invoiced / 'paid' in the pipeline, and has no calendar events of its own yet (crew events cleared)", cleared,
    { paymentStatus: b.paymentStatus, paymentType: b.paymentType, pipelineStage: b.pipelineStage, invoiceSentAt: b.invoiceSentAt, crewGoogleEventIds: b.crewGoogleEventIds, cancelReason: b.cancelReason });
  // Why the old tag matters: a visit moved for one time only (usual Thu 12-03,
  // done Tue 12-08) books its next visit on the usual cycle (Thu 03-04). If
  // that next visit carries the old tag and the owner later sets it to a new
  // date (Wed 03-10), its repeats are pulled back to the old Thursday cycle.
  const movedDone = job("2026-12-08", { status: "completed", completedAt: "2026-12-08T15:00:00Z", tags: ["usual-cycle:2026-12-03"] });
  const nextDate = nextOf(movedDone);
  const nextRow = { ...app.nextVisitBase(movedDone), scheduledDate: nextDate };
  const redated = { ...nextRow, scheduledDate: "2027-03-10" };
  check("D16", "one-time-moved visit (usual Thu 12-03, done Tue 12-08) books Thu 2027-03-04; that visit set to Wed 03-10 later repeats Wed 2027-06-09 (not pulled back to Thu 06-03)",
    nextDate === "2027-03-04" && nextOf(redated) === "2027-06-09", { nextDate, afterRedate: nextOf(redated), tags: nextRow.tags });
}

// ── Skip ──────────────────────────────────────────────────────────────────
{
  const p = app.skipVisitPlan(job("2026-12-03"), "customer cancelled", "2026-12-03");
  check("D17", "Skip on Thu 12-03: the visit moves to its next date 2027-03-04, stays scheduled, nothing else changes", p.nextDate === "2027-03-04" && p.patch.scheduledDate === "2027-03-04" && p.patch.status === "scheduled", p);
  const movedOnce = job("2026-12-11", { tags: ["usual-cycle:2026-12-04"] });
  const p2 = app.skipVisitPlan(movedOnce, "customer cancelled", "2026-12-11");
  check("D18", "Skip on a one-time-moved visit (Fri 12-11, usual 12-04): next visit is the usual 2027-03-05", p2.patch.scheduledDate === "2027-03-05", p2);
  // A leftover old visit next to the booked next visit: skipping it must not make a second visit on 2027-03-04.
  const leftover = job("2026-12-03", { status: "in_progress", arrivedAt: Date.parse("2026-12-03T14:00:00Z") });
  const booked = job("2027-03-04", { id: "v-next" });
  const p3 = app.skipVisitPlan(leftover, "customer cancelled", "2026-12-05", [leftover, booked]);
  check("D19", "Skip on a leftover visit whose next visit is already booked: it is cancelled, not moved onto 2027-03-04 (no second stop)",
    p3.patch.status === "cancelled" && p3.patch.scheduledDate === undefined, p3.patch);
}

if (OLD) console.log("\n(old code: D7, D8 and D13-D15/D19 show the bugs; the rest describe what already worked)");
done();
