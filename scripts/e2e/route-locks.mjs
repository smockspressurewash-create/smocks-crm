// node scripts/e2e/route-locks.mjs
// Owner report 2026-12-11: a locked trash route came undone. Locks now keep
// each stop's time; a stop with a lost time gets it back; new stops never go
// in front of a locked first stop or behind a locked last stop. Demo data only.
import { load, check, done } from "./trash-audit-lib.mjs";
const lib = await load(`export * from "./src/lib/routeLocks.ts"; export { placeStopInDay, orderDayStops } from "./src/lib/utils.ts";`, "neutral");
const fri = "2026-12-11", nextFri = "2026-12-18", sat = "2026-12-12";
const job = (id, cid, time, date = fri, lat = 40, lng = -77) => ({ id, customerId: cid, scheduledTime: time, scheduledDate: date, status: "scheduled", serviceCategory: "trash_can", lat, lng });
let locks = lib.setLocksFor({}, [job("a", "A", "09:00"), job("z", "Z", "13:30")], true);
check("R1", "lock remembers time and weekday", locks.A.time === "09:00" && locks.Z.time === "13:30" && locks.Z.wd === 5);
check("R2", "unlock removes it", !("A" in lib.setLocksFor(locks, [job("a", "A", "09:00")], false)));
const jobs = [job("z2", "Z", "", nextFri), job("a2", "A", "08:00", nextFri), job("s", "Z", "", sat), job("old", "Z", "", "2026-12-04"), job("u", "U", "")];
const back = lib.lockedTimesToRestore(jobs, locks, fri);
check("R3", "locked stop with lost time gets it back", back.length === 1 && back[0].id === "z2" && back[0].scheduledTime === "13:30");
check("R4", "not restored: other weekday, past day, unlocked, already timed", !back.some(r => ["s", "old", "u", "a2"].includes(r.id)));
const re = lib.relockSaved(locks, [{ customerId: "Z", scheduledDate: fri, scheduledTime: "14:00" }, { customerId: "U", scheduledDate: fri, scheduledTime: "10:00" }]);
check("R5", "saving keeps locks at the new time, adds none", re.Z.time === "14:00" && !re.U);
// Day: A 9:00 (west) ... Z 13:30 locked last (east). New stop far east would normally go after Z.
const day = [job("a", "A", "09:00", fri, 40, -77.5), job("m", "M", "11:00", fri, 40, -77.2), job("z", "Z", "13:30", fri, 40, -76.9)];
const free = lib.placeStopInDay(day, { lat: 40, lng: -76.5 });
const kept = lib.placeStopInDay(day, { lat: 40, lng: -76.5 }, { keepLast: true });
check("R6", "without lock the new stop goes last", free.index === 3);
check("R7", "with last stop locked it goes before it", kept.index < 3 && kept.time < "13:30");
const keptFirst = lib.placeStopInDay(day, { lat: 40, lng: -78 }, { keepFirst: true });
check("R8", "with first stop locked it goes after it", keptFirst.index >= 1 && keptFirst.time > "09:00");
check("R9", "old true-style lock still counts as locked", lib.isLockedCustomer({ X: true }, "X") && !lib.isLockedCustomer({}, "X"));
done();
