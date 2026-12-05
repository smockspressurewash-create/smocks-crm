// Automatic "on my way" text with an ETA, sent when a stop is finished.
//
// Owner requests: "when he finishes a job it tells the next his ETA" and
// "make sure once Will starts his trash can route it starts the
// automation". Every place a stop can be finished calls this: the crew
// portal's Complete wizard, the owner's My Work "Done, next stop", the Jobs
// page status change and the job popup.
//
// Rules: the next stop must be today, not done or cancelled, not an earlier
// stop left open, and no more than 90 minutes out. Never to a customer who
// replied STOP or has no phone, once per stop per day (also checked against
// the next job's activity log), and only when "Automatic On My Way Texts" is
// on in Settings (on by default).
import type { Job } from "../types";
import { localDateStr, fetchDriveDistance, haversineMiles, orderDayStops, timeToMinutes } from "./utils";
import { twilioSend, logOutboundSmsToInbox } from "./messaging";

export const otwAutoKey = (job: any, day = localDateStr()) => `crm.otwAuto.${job?.id}@${day}`;

// True when this job's customer already got an automatic "on my way" text today.
export const autoOtwSentToday = (job: any): boolean => {
  const day = localDateStr();
  try { if (localStorage.getItem(otwAutoKey(job, day))) return true; } catch { /* private mode */ }
  return (job?.commLog || []).some((c: any) => c?.date === day && /on my way message sent .*automatic/i.test(String(c?.note || "")));
};

// Manual On My Way buttons ask before sending a second one.
export const confirmSecondOtw = (job: any, name?: string): boolean =>
  !autoOtwSentToday(job) || window.confirm(`${name || "This customer"} already got an automatic "on my way" text today. Send another?`);

// The next open stop today after `finished`, in the day's route order
// (lib/utils.ts orderDayStops: times compared as times — "9:30" before
// "10:00" — and a stop with no time placed by its map location).
export const pickNextStop = (finished: any, candidates: any[]): any | null => {
  const day = localDateStr();
  const open = candidates.filter(j => j && j.id !== finished?.id && j.scheduledDate === day && j.status !== "completed" && j.status !== "cancelled");
  if (open.length === 0) return null;
  const placed = finished && (timeToMinutes(finished.scheduledTime) != null || (typeof finished.lat === "number" && typeof finished.lng === "number"));
  if (!placed) return orderDayStops(open)[0] || null;
  const route = orderDayStops([...open, finished]);
  return route.slice(route.findIndex(j => j.id === finished.id) + 1)[0] || null;
};

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([p, new Promise<null>(r => setTimeout(() => r(null), ms))]).catch(() => null);

const currentPosition = (): Promise<{ lat: number; lng: number } | null> =>
  new Promise(resolve => {
    try {
      if (typeof navigator === "undefined" || !navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
        () => resolve(null),
        { enableHighAccuracy: false, timeout: 6000, maximumAge: 120000 },
      );
    } catch { resolve(null); }
  });

// Drive minutes from here (or the stop just finished) to the next stop.
// Google's drive time first; a straight-line estimate if that isn't available.
export const estimateDriveMinutes = async (finished: any, next: any, settings: any): Promise<number | null> => {
  const here = await currentPosition();
  const fromLatLng = here || (Number.isFinite(Number(finished?.lat)) && Number.isFinite(Number(finished?.lng)) ? { lat: Number(finished.lat), lng: Number(finished.lng) } : null);
  const key = settings?.googleGeocodingKey || settings?.googleMapsKey || settings?.mapsKey;
  const origin = fromLatLng ? `${fromLatLng.lat},${fromLatLng.lng}` : (finished?.address || "");
  if (key && origin && next?.address) {
    const r = await withTimeout(fetchDriveDistance(origin, next.address, key), 6000);
    if (r?.durationSeconds) return Math.max(1, Math.round(r.durationSeconds / 60));
  }
  const toLat = Number(next?.lat), toLng = Number(next?.lng);
  if (fromLatLng && Number.isFinite(toLat) && Number.isFinite(toLng) && (toLat || toLng)) {
    const miles = haversineMiles(fromLatLng.lat, fromLatLng.lng, toLat, toLng);
    return Math.max(3, Math.round((miles * 1.35) / 28 * 60)); // roads ~35% longer than a straight line, ~28 mph
  }
  return null;
};

const clockAt = (minutesFromNow: number) =>
  new Date(Date.now() + minutesFromNow * 60000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

export const buildOtwMessage = (next: any, customer: any, settings: any, etaMin: number | null): string => {
  const first = customer?.firstName || "there";
  const company = settings?.companyName || "Crew Boss";
  const eta = etaMin ? ` ETA about ${etaMin} min (around ${clockAt(etaMin)}).` : "";
  return next?.serviceCategory === "trash_can"
    ? `Hi ${first}, ${company} just finished the stop before yours and is on the way to clean your trash cans now!${eta}`
    : `Hi ${first}, your ${company} crew just finished up nearby and is on the way to you now!${eta}`;
};

// Sends the automatic text to `next`'s customer. Fire-and-forget: never throws.
// `logOnNextJob` adds the activity-log note to the next job.
export const sendAutoOnMyWay = async (opts: {
  finished: any; next: any | null; customer: any | null; settings: any;
  toast?: (msg: string, color?: string) => void;
  logOnNextJob?: (jobId: string, patch: Partial<Job>) => any;
  isPreview?: boolean;
}): Promise<"sent" | "skipped" | "failed"> => {
  const { finished, next, customer, settings, toast, logOnNextJob, isPreview } = opts;
  try {
    if (isPreview || !next || !customer) return "skipped";
    if (settings?.autoOnMyWayText === false) return "skipped";
    if (!customer.phone || customer.smsOptOut || !settings?.twilioSid) return "skipped";
    const day = localDateStr();
    if (next.scheduledDate !== day || next.status === "completed" || next.status === "cancelled" || next.id === finished?.id) return "skipped";
    if (next.scheduledTime && finished?.scheduledTime && next.scheduledTime < finished.scheduledTime) return "skipped";
    if (next.scheduledTime) {
      const mins = (new Date(`${day}T${next.scheduledTime}`).getTime() - Date.now()) / 60000;
      if (Number.isFinite(mins) && mins > 90) return "skipped";
    }
    if (autoOtwSentToday(next)) return "skipped";
    const key = otwAutoKey(next, day);
    try { localStorage.setItem(key, "1"); } catch { /* private mode */ }
    const etaMin = await estimateDriveMinutes(finished, next, settings).catch(() => null);
    const msg = buildOtwMessage(next, customer, settings, etaMin);
    try {
      await twilioSend(settings as any, customer.phone, msg);
    } catch (e: any) {
      try { localStorage.removeItem(key); } catch { /* private mode */ }
      console.warn("[AutoOTW] text failed:", e?.message);
      toast?.(`Couldn't text ${customer.firstName || "the next customer"} that you're on the way — tap On My Way on their job`, "yellow");
      return "failed";
    }
    logOutboundSmsToInbox({ contactName: `${customer.firstName || ""} ${customer.lastName || ""}`.trim(), contactPhone: customer.phone, customerId: customer.id, body: msg }).catch(() => {});
    toast?.(`📍 "On my way" text sent to ${customer.firstName || "the next customer"}${etaMin ? ` (ETA ~${etaMin} min)` : ""}`, "green");
    try {
      logOnNextJob?.(next.id, { commLog: [...(next.commLog || []), { id: `otw-${Date.now()}`, type: "note" as const, date: day, note: `📍 On my way message sent via text (automatic${etaMin ? `, ETA ~${etaMin} min` : ""})` }] } as any);
    } catch { /* best effort */ }
    return "sent";
  } catch (e: any) {
    console.warn("[AutoOTW] skipped after error:", e?.message);
    return "failed";
  }
};
