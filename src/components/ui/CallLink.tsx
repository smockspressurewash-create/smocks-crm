// Tap-to-call for a stop's customer.
//
// Owner report 2026-12-05: "on the dashboard half the numbers for clients
// aren't showing... if he wants to quick dial". Every place a route stop's
// customer is listed shows this: the number comes from the customer (any of
// their phone fields) and falls back to the job's own phone. Shows nothing
// when there's no number on file. Thumb-sized at 390px.
import React from "react";
import { Phone } from "lucide-react";
import { customerPhone, telHref } from "../../lib/customerPhone";

export function CallLink({ customer, job, phone, showNumber = false, className = "" }: { customer?: any; job?: any; phone?: string; showNumber?: boolean; className?: string }) {
  const p = phone || customerPhone(customer, job);
  if (!p) return null;
  const who = customer ? `${customer.firstName || ""} ${customer.lastName || ""}`.trim() : "";
  return (
    <a
      href={telHref(p)}
      onClick={e => e.stopPropagation()}
      aria-label={`Call ${who || p}`}
      title={`Call ${p}`}
      data-call-link
      className={(showNumber
        ? "inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-green-700/40 bg-green-950/30 text-green-300 text-[11px] hover:bg-green-900/40"
        : "inline-flex items-center justify-center w-9 h-9 rounded-lg border border-green-700/40 bg-green-950/30 text-green-300 hover:bg-green-900/40")
        + " flex-shrink-0 transition " + className}
    >
      <Phone size={showNumber ? 11 : 14} />{showNumber && <span className="whitespace-nowrap">{p}</span>}
    </a>
  );
}
