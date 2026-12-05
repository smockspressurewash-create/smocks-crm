// "Cans not out" on a trash can stop (owner request 2026-12-03, Will's voice
// memo: two clear buttons on a stop, "Skip" and "Cans not out").
//
// Cans not out = the crew got there and the cans weren't at the curb. The
// customer always gets a text saying so (wording set by the owner in Trash
// Cans -> Settings, trashCansNotOutText). The cans-not-out fee works as it
// did before: with a saved card it's charged and the text says so; with no
// card nothing is charged and the fee is flagged for the office to collect
// (Trash Cans page). The stop stays open. Used by the crew/owner trash
// stop screen (EmployeePortal) and the owner's My Work card (Dashboard).
//
// "Skip" (customer cancelled or rescheduled) is lib/skipVisit.ts and sends
// no text.
import { chargeSavedPaymentMethod } from "./stripe";
import { twilioSend, logOutboundSmsToInbox } from "./messaging";
import { fmt, localDateStr, uid, withTimeout } from "./utils";
import { taxOf } from "./jobWrite";
import { fetchServerJob } from "./jobStatusGuard";
import { defaultTaxRate } from "../components/ui/SalesTaxControl";

export const DEFAULT_CANS_NOT_OUT_TEXT = "Hi {first}, we stopped by for your trash can cleaning today but your cans weren't at the curb, so we couldn't clean them. — {company}";

// The note left on the job; also how a second tap knows it's done already.
const NOTE_MARK = "🗑 Cans not out";

export const cansNotOutDone = (job: any): boolean =>
  !!(job?.inconvenienceFeeCharged || job?.inconvenienceFeePendingConfirmation) ||
  (Array.isArray(job?.commLog) && job.commLog.some((n: any) => typeof n?.note === "string" && n.note.startsWith(NOTE_MARK) && n.date === localDateStr()));

export const cansNotOutMessage = (settings: any, customer: any, feeLine = ""): string => {
  const tpl = String(settings?.trashCansNotOutText || "").trim() || DEFAULT_CANS_NOT_OUT_TEXT;
  const body = tpl.replace(/\{first\}/g, customer?.firstName || "there").replace(/\{company\}/g, settings?.companyName || "us");
  return feeLine ? `${body} ${feeLine}` : body;
};

// BUG FIX (2026-12-05) — the cans-not-out fee was charged with no sales tax.
// Same switch and rate as trash can jobs (lib/salesTax.ts): tax is on unless
// "trash cans: no sales tax" is set, at the business rate (6% if unset). The
// charge, the confirm box, the customer's text and the job all use `total`.
export const cansNotOutFee = (settings: any): { base: number; tax: number; total: number; rate: number; label: string } => {
  const name = String(settings?.trashCanInconvenienceFeeName || "Cans Not Out Fee").toLowerCase();
  const base = Number(settings?.trashCanInconvenienceFeeAmount) || 15;
  const rate = settings?.trashCanTaxOn !== false ? defaultTaxRate(settings) : 0;
  const tax = rate > 0 ? taxOf(base, rate) : 0;
  const total = Math.round((base + tax) * 100) / 100;
  const label = tax > 0 ? `${fmt(total)} ${name} (${fmt(base)} + ${fmt(tax)} sales tax)` : `${fmt(total)} ${name}`;
  return { base, tax, total, rate, label };
};

export async function cansNotOut(o: {
  job: any; customer: any; settings: any; toast?: (m: string, t?: string) => void;
  saveJob: (patch: any) => any; canCharge: boolean;
}): Promise<boolean> {
  const { job, customer, settings, toast, saveJob } = o;
  if (!customer) { toast?.("No customer on this stop", "red"); return false; }
  if (cansNotOutDone(job)) { toast?.("Cans not out was already sent for this stop", "yellow"); return false; }
  const feeName = settings?.trashCanInconvenienceFeeName || "Cans Not Out Fee";
  const { total: feeAmount, label: feeLabel } = cansNotOutFee(settings);
  const hasCard = !!(customer.savedPaymentMethodId && customer.stripeCustomerId);
  const willCharge = o.canCharge && hasCard;
  const name = `${customer.firstName || ""} ${customer.lastName || ""}`.trim() || "this customer";
  const what = [customer.phone ? "text them" : "", willCharge ? `charge the ${feeLabel}` : `save the ${feeLabel} for the office to collect`].filter(Boolean).join(" and ");
  if (!window.confirm(`Cans not out at ${name}'s?${what ? ` We'll ${what}.` : " (No phone on file, so no text.)"}`)) return false;
  // BUG FIX (trash audit 2026-12-05) — the "already done" check only read
  // this screen's copy of the stop, so the owner's phone and the crew's (or
  // an old screen) could each text the customer and charge the fee. Ask the
  // server too before texting or charging.
  const live = await fetchServerJob(job.id);
  if (live && cansNotOutDone({ ...job, ...live })) { toast?.("Cans not out was already sent for this stop (on another device)", "yellow"); return false; }

  let charged = false;
  if (willCharge) {
    try {
      await chargeSavedPaymentMethod(customer.stripeCustomerId, customer.savedPaymentMethodId, Math.round(feeAmount * 100), "usd", feeName, undefined, job.owner_id);
      charged = true;
    } catch (e: any) {
      toast?.(`Fee charge failed — ${e?.message || "unknown error"} — flagged for the owner to collect`, "red");
    }
  }

  let texted = false;
  const body = cansNotOutMessage(settings, customer, charged ? `A ${feeLabel} was charged to your card on file.` : "");
  if (customer.phone) {
    try {
      await withTimeout(twilioSend(settings, customer.phone, body), 15000, "Cans not out text");
      logOutboundSmsToInbox({ contactName: name, contactPhone: customer.phone, customerId: customer.id, body }).catch(() => {});
      texted = true;
    } catch (e: any) {
      toast?.(`Text didn't send — ${e?.message || "check connection"}`, "red");
    }
  }

  // BUG FIX (trash audit 2026-12-05) — with no card on file (or a crew login
  // that can't charge cards) the fee was neither charged nor flagged, so it
  // was never collected; the crew screen's old fee button flagged it, and the
  // Trash Cans page's "fees needing collection" list expects it. It is
  // flagged for the office now whenever it wasn't charged.
  const bits = [texted ? "customer texted" : customer.phone ? "text failed" : "no phone on file",
    charged ? `${fmt(feeAmount)} ${feeName} charged` : willCharge ? "fee charge failed, flagged for the office" : hasCard ? "fee flagged for the office (this login can't charge cards)" : "fee flagged for the office (no card on file)"].join(", ");
  const log = Array.isArray(live?.commLog) ? live!.commLog! : Array.isArray(job.commLog) ? job.commLog : [];
  const patch: any = { commLog: [...log, { id: uid(), type: "note", date: localDateStr(), note: `${NOTE_MARK} — ${bits}` }] };
  if (charged) Object.assign(patch, { inconvenienceFeeCharged: feeAmount, inconvenienceFeeChargedAt: new Date().toISOString(), inconvenienceFeePendingConfirmation: false });
  else patch.inconvenienceFeePendingConfirmation = true;
  let res: any = null;
  try { res = await saveJob(patch); } catch (e) { res = { error: e }; }
  if (res?.error && charged) toast?.(`Charged ${fmt(feeAmount)}, but not recorded on the job. Tell the office so it isn't charged twice.`, "yellow");
  else if (res?.error) toast?.(`Cans not out — ${bits}, but it didn't save on the stop: ${res.error?.message || "unknown error"}`, "yellow");
  else toast?.(`Cans not out — ${bits} ✓`, "green");
  return texted || charged || !res?.error;
}
