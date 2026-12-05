import { useEffect, useMemo, useState } from "react";
import { supabase } from "../lib/supabase";

// Customers for the stops on screen, by id. Uses the app's customer list
// and, for any stop whose customer isn't in it (a customer added on another
// device, or a saved list on this phone that's out of date or too big to
// keep), reads just those customers from the server. Owner report
// 2026-12-05: names and numbers missing on the home page.
const fetched = new Map<string, any>();
const asked = new Set<string>();

export function useStopCustomers(customerIds: Array<string | undefined | null>, customers: any[]): (id?: string | null) => any {
  const [, setTick] = useState(0);
  const byId = useMemo(() => new Map((customers || []).map((c: any) => [c.id, c])), [customers]);
  const missing = Array.from(new Set(customerIds.filter((id): id is string => !!id && !byId.has(id) && !fetched.has(id) && !asked.has(id))));
  const key = missing.sort().join(",");
  useEffect(() => {
    if (!key) return;
    const ids = key.split(",");
    ids.forEach(id => asked.add(id));
    let alive = true;
    (async () => {
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100);
        try {
          const { data, error } = await (supabase as any).from("customers").select("*").in("id", chunk);
          if (error) throw error;
          (Array.isArray(data) ? data : []).forEach((c: any) => fetched.set(c.id, c));
        } catch {
          // Offline or slow: ask again on a later screen update.
          setTimeout(() => chunk.forEach(id => asked.delete(id)), 30000);
        }
      }
      if (alive) setTick(t => t + 1);
    })();
    return () => { alive = false; };
  }, [key]);
  return (id?: string | null) => (id ? byId.get(id) || fetched.get(id) : undefined);
}
