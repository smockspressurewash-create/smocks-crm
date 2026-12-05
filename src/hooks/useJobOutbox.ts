import { useEffect, useRef } from "react";
import { flushJobOutbox, pendingJobPatchCount, withPendingPatches } from "../lib/jobOutbox";

// Sends job changes saved without signal (lib/jobOutbox.ts) as soon as the
// phone can reach the server again: every 15 seconds, when the phone says
// it's back online, and when the app comes back to the front. Until then the
// screen shows this phone's copy of those jobs.
export function useJobOutbox(opts: { setJobs: (fn: (prev: any[]) => any[]) => void; toast?: (msg: string, tone?: "green" | "red" | "yellow") => void; enabled: boolean }) {
  const { setJobs, enabled } = opts;
  const toastRef = useRef(opts.toast);
  toastRef.current = opts.toast;
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    if (pendingJobPatchCount() > 0) setJobs(prev => withPendingPatches(prev));
    const run = async () => {
      if (pendingJobPatchCount() === 0) return;
      const r = await flushJobOutbox();
      if (!alive) return;
      if (r.sent > 0) toastRef.current?.(`Saved ${r.sent} change${r.sent !== 1 ? "s" : ""} made without signal ✓`, "green");
      if (r.refused > 0) toastRef.current?.(`${r.refused} change${r.refused !== 1 ? "s" : ""} made without signal couldn't be saved — the server refused ${r.refused !== 1 ? "them" : "it"}. Check the job${r.refused !== 1 ? "s" : ""} and try again.`, "red");
    };
    run();
    const timer = setInterval(run, 15000);
    const onOnline = () => { run(); };
    const onVisible = () => { if (document.visibilityState === "visible") run(); };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled]); // eslint-disable-line react-hooks/exhaustive-deps
}
