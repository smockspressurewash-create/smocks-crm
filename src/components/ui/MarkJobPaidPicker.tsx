// "Mark paid" picker for a finished job: tap how they paid and it's saved,
// then a receipt goes out (lib/markJobPaid.ts).
import React, { useState } from "react";
import { fmt } from "../../lib/utils";
import { jobPriceWithTax } from "../../lib/salesTax";
import { PAY_METHODS, markJobPaidByHand } from "../../lib/markJobPaid";
import { GBtn } from "./GBtn";

export const MarkJobPaidPicker = ({ job, customer, settings, ownerId, saveJob, toast, onClose }: {
  job: any; customer: any; settings: any; ownerId?: string;
  saveJob: (jobId: string, patch: any) => Promise<any>;
  toast?: (msg: string, color?: string) => void;
  onClose: () => void;
}) => {
  const [busy, setBusy] = useState<string | null>(null);
  if (!job) return null;
  const priced = jobPriceWithTax(job, settings);
  const who = customer ? `${customer.firstName || ""} ${customer.lastName || ""}`.trim() : job.address;
  const pick = async (method: string) => {
    if (busy) return;
    setBusy(method);
    const ok = await markJobPaidByHand({ job, customer, settings, method, ownerId, saveJob, toast });
    setBusy(null);
    if (ok) onClose();
  };
  return (
    <div className="fixed inset-0 z-[400] bg-black/70 flex items-end sm:items-center justify-center p-4" onClick={() => !busy && onClose()} data-mark-paid-modal>
      <div className="w-full max-w-sm rounded-2xl border border-white/15 bg-zinc-950 p-4 space-y-3" onClick={e => e.stopPropagation()}>
        <div className="font-semibold text-sm">Mark paid — {fmt(priced.total)}</div>
        <div className="text-[11px] text-white/50">{who}{priced.tax > 0 ? ` · includes ${fmt(priced.tax)} sales tax` : ""}</div>
        <div className="text-xs text-white/60">How did they pay? A receipt is sent automatically.</div>
        <div className="grid grid-cols-3 gap-2">
          {PAY_METHODS.map(m => (
            <button key={m} onClick={() => pick(m)} disabled={!!busy} data-mark-paid-method={m}
              className={"py-3 rounded-xl text-sm border transition disabled:opacity-50 " + (busy === m ? "border-green-500 bg-green-950/40 text-green-200" : "border-white/15 bg-black/40 text-white/80 hover:border-green-500/60")}>
              {busy === m ? "Saving…" : m}
            </button>
          ))}
        </div>
        <GBtn variant="ghost" className="w-full !justify-center" disabled={!!busy} onClick={onClose}>Cancel</GBtn>
      </div>
    </div>
  );
};
