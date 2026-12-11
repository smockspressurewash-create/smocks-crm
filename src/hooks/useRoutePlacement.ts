import { useEffect, useRef } from "react";
import { supabase } from "../lib/supabase";
import { placeStopInDay, timeToMinutes, today } from "../lib/utils";
import { geocodeAddresses } from "../lib/geocode";
import { trackJobWrite } from "../lib/jobSync";
import { lockedTimesToRestore, isLockedCustomer } from "../lib/routeLocks";

// A trash can stop added to a route day with no time (new customer, signup,
// trash day changed, moved to another day, Alfred, a job made by hand) is
// put where it adds the least driving in that day's saved order and given a
// time between the stops before and after it. Nothing else on the day moves
// and nothing re-optimizes on its own (owner report 2026-12-05: "if he adds
// someone on the day it just adds them on the bottom"). A stop without a
// map location is looked up first (Google key, else our free lookup). The
// save only lands if the stop still has no time on the server, so two
// devices never fight over it.
export function useRoutePlacement(opts: { jobs: any[]; setJobs: (fn: (prev: any[]) => any[]) => void; settings: any; enabled: boolean }) {
  const { jobs, setJobs, settings, enabled } = opts;
  const busy = useRef(false);
  const tried = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!enabled || busy.current) return;
    const todayYmd = today();
    const isTrash = (j: any) => j?.serviceCategory === "trash_can";
    // A locked stop whose time went missing gets its locked time back first,
    // so it is never placed somewhere new by map.
    const locks = settings?.trashRouteLocks || {};
    const restore = lockedTimesToRestore(jobs as any[], locks, todayYmd).filter(r => !tried.current.has(r.id));
    if (restore.length > 0) {
      busy.current = true;
      (async () => {
        try {
          for (const r of restore) {
            tried.current.add(r.id);
            setJobs(prev => prev.map((x: any) => x.id === r.id && timeToMinutes(x.scheduledTime) == null ? { ...x, scheduledTime: r.scheduledTime } : x));
            await trackJobWrite(r.id, (supabase as any).from("jobs").update({ scheduledTime: r.scheduledTime }).eq("id", r.id).or("scheduledTime.is.null,scheduledTime.eq.").select("id")).catch(() => null);
          }
        } finally { busy.current = false; }
      })();
      return;
    }
    const dayHasOrder = (j: any) => jobs.some((x: any) => x.id !== j.id && isTrash(x) && x.scheduledDate === j.scheduledDate && x.status !== "cancelled" && timeToMinutes(x.scheduledTime) != null);
    const todo = jobs.filter((j: any) => isTrash(j) && j.status === "scheduled" && timeToMinutes(j.scheduledTime) == null
      && String(j.scheduledDate || "") >= todayYmd && j.dayAssignmentConfirmed !== false && !tried.current.has(j.id) && dayHasOrder(j));
    if (todo.length === 0) return;
    busy.current = true;
    (async () => {
      try {
        const lookup = todo.filter((j: any) => typeof j.lat !== "number" || typeof j.lng !== "number").map((j: any) => String(j.address || "").trim()).filter(Boolean);
        const key = settings?.googleGeocodingKey || settings?.googleMapsKey || settings?.mapsKey || "";
        const geo: Record<string, { lat: number; lng: number }> = lookup.length ? (await geocodeAddresses(lookup, key).catch(() => ({ found: {} as Record<string, { lat: number; lng: number }> }))).found : {};
        const working = jobs.map((j: any) => ({ ...j }));
        for (const j of todo) {
          tried.current.add(j.id);
          const loc = typeof j.lat === "number" && typeof j.lng === "number" ? { lat: j.lat, lng: j.lng } : geo[String(j.address || "").trim()];
          if (!loc) continue;
          const day = working.filter((x: any) => isTrash(x) && x.scheduledDate === j.scheduledDate && x.status !== "cancelled" && x.id !== j.id);
          const timed = day.filter((x: any) => timeToMinutes(x.scheduledTime) != null).sort((a: any, b: any) => (timeToMinutes(a.scheduledTime) as number) - (timeToMinutes(b.scheduledTime) as number));
          const spot = placeStopInDay(day, loc, { keepFirst: isLockedCustomer(locks, timed[0]?.customerId), keepLast: isLockedCustomer(locks, timed[timed.length - 1]?.customerId) });
          if (!spot) continue;
          const patch = { scheduledTime: spot.time, lat: loc.lat, lng: loc.lng };
          const w = working.find((x: any) => x.id === j.id); if (w) Object.assign(w, patch);
          setJobs(prev => prev.map((x: any) => x.id === j.id && timeToMinutes(x.scheduledTime) == null ? { ...x, ...patch } : x));
          await trackJobWrite(j.id, (supabase as any).from("jobs").update(patch).eq("id", j.id).or("scheduledTime.is.null,scheduledTime.eq.").select("id")).catch(() => null);
        }
      } finally {
        busy.current = false;
      }
    })();
  }, [jobs, enabled, settings?.trashRouteLocks]); // eslint-disable-line react-hooks/exhaustive-deps
}
