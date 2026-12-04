// InvoiceTaxCatchUp.tsx — "Add sales tax to N unsent invoices".
//
// Will (2026-12-04): "Sales tax still not showing for some. I did it on the
// one screen, but it doesn't seem to like automatically do it for
// everything." Invoices made before sales tax was on still have none, and
// the only fix was opening each one and tapping "+ Add 6% sales tax". This
// shows the owner how many unsent, unpaid invoices are missing it and adds
// the business rate to all of them after one confirm. Sent, viewed or paid
// invoices are never changed (lib/salesTax.ts unsentInvoicesMissingTax), and
// each write re-checks on the server that the invoice is still unpaid and
// untaxed, so nothing is taxed twice.
import React, { useMemo, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { GBtn } from "./GBtn";
import { fmt } from "../../lib/utils";
import { supabase } from "../../lib/supabase";
import { unsentInvoicesMissingTax } from "../../lib/salesTax";

export function InvoiceTaxCatchUp({ estimates = [], jobs = [], customers = [], settings, setEstimates, toast, className = "" }: {
  estimates?: any[]; jobs?: any[]; customers?: any[]; settings: any; setEstimates: (fn: (prev: any[]) => any[]) => void; toast?: (msg: string, tone?: string) => void; className?: string;
}) {
  const fixes = useMemo(() => unsentInvoicesMissingTax(estimates, jobs, settings), [estimates, jobs, settings]);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  if (fixes.length === 0) return null;
  const n = fixes.length;
  const taxSum = fixes.reduce((s, f) => s + f.tax, 0);
  const nameOf = (id: string) => { const c = customers.find((x: any) => x.id === id); return c ? `${c.firstName || ""} ${c.lastName || ""}`.trim() || "Customer" : "Customer"; };

  const run = async () => {
    setBusy(true);
    const done: Record<string, { tax: number; total: number }> = {};
    let failed = 0;
    // A few at a time: a big list finishes quickly without flooding the server.
    for (let i = 0; i < fixes.length; i += 5) {
      await Promise.all(fixes.slice(i, i + 5).map(async f => {
        try {
          const patch = { tax: f.tax, total: f.total };
          const r = await (supabase as any).from("estimates").update(patch)
            .eq("id", f.id).is("paidAt", null).or("tax.is.null,tax.eq.0").select("id");
          if (r?.error || !Array.isArray(r?.data) || r.data.length === 0) { failed++; return; }
          done[f.id] = patch;
        } catch { failed++; }
      }));
    }
    const ok = Object.keys(done).length;
    if (ok) setEstimates((prev: any[]) => prev.map(e => done[e.id] ? { ...e, ...done[e.id] } : e));
    setBusy(false);
    setConfirming(false);
    if (ok && !failed) toast?.(`Added sales tax to ${ok} invoice${ok !== 1 ? "s" : ""} ✓`, "green");
    else if (ok) toast?.(`Added sales tax to ${ok} invoice${ok !== 1 ? "s" : ""}. ${failed} didn't save (paid or changed since) — open them to check.`, "yellow");
    else toast?.("No invoices were changed — they may have been paid or changed already. Refresh and try again.", "red");
  };

  return (
    <div data-invoice-tax-catchup className={"rounded-xl border border-yellow-700/40 bg-yellow-950/20 p-3 text-xs " + className}>
      <div className="flex items-start gap-2">
        <AlertTriangle size={13} className="text-yellow-400 mt-0.5 flex-shrink-0" />
        <div className="flex-1 min-w-0 text-yellow-100/90">
          {n} unsent invoice{n !== 1 ? "s have" : " has"} no sales tax. Adding it puts {fmt(taxSum)} of tax on {n !== 1 ? "them" : "it"}. Sent or paid invoices are not changed.
        </div>
      </div>
      {!confirming ? (
        <div className="mt-2 flex justify-end">
          <GBtn data-invoice-tax-catchup-open onClick={() => setConfirming(true)} className="!text-xs !py-1.5">Add sales tax to {n} unsent invoice{n !== 1 ? "s" : ""}</GBtn>
        </div>
      ) : (
        <div className="mt-2 space-y-1.5">
          <div className="max-h-40 overflow-y-auto space-y-1">
            {fixes.slice(0, 50).map(f => (
              <div key={f.id} className="flex justify-between gap-2 text-white/70">
                <span className="truncate">{nameOf(f.customerId)}</span>
                <span className="flex-shrink-0">{fmt(f.before)} → <span className="text-white font-semibold">{fmt(f.total)}</span> <span className="text-white/40">(+{fmt(f.tax)}, {f.rate}%)</span></span>
              </div>
            ))}
            {n > 50 && <div className="text-white/40">…and {n - 50} more</div>}
          </div>
          <div className="flex justify-end gap-2">
            <GBtn variant="ghost" disabled={busy} onClick={() => setConfirming(false)} className="!text-xs !py-1.5">Cancel</GBtn>
            <GBtn data-invoice-tax-catchup-confirm disabled={busy} onClick={run} className="!text-xs !py-1.5">{busy ? "Adding…" : `Yes, add tax to ${n}`}</GBtn>
          </div>
        </div>
      )}
    </div>
  );
}
