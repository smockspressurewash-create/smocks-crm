// Charge the card on file when a stop is finished.
//
// Owner request (2026-12-02): "for trash can cleaning clients, usually he
// doesn't send an invoice, he just charges them with a card... automatically
// charges them once he finishes the job."
//
// Called from every place a stop can be finished (owner home page "Finish
// job", Jobs page status change; the crew app's Complete wizard has its own
// copy of the same rule). A job is charged when:
//   - it isn't already paid, and has an amount;
//   - the customer has a saved card (Stripe customer + saved card) and
//     Stripe is set up;
//   - and either it's a trash can stop and "Charge trash can customers'
//     card when a stop is finished" is on (Trash Cans → Settings), or the
//     customer has "Auto-charge on completion" on for a repeating job.
// One charge per job: a claim in this browser plus the job's own paid status
// stop a double tap or a second device from charging twice, and Stripe's
// own duplicate check covers a retry within a minute. The result is saved on
// the job (paid + card, or a "card charge failed" note and tag) so nothing is
// lost if the charge fails.
import type { Job } from "../types";
import { chargeSavedPaymentMethod, sendPaymentReceipt } from "./stripe";
import { localDateStr, fmt } from "./utils";
import { jobPriceWithTax } from "./salesTax";
import { fetchServerJob } from "./jobStatusGuard";

// What the customer owes for the job: price after discounts, plus sales tax
// (added when the job was priced without it — see lib/salesTax.ts).
export const jobAmountDue = (job: any, settings?: any): number => jobPriceWithTax(job, settings).total;

export const autoChargeEligible = (job: any, customer: any, settings: any): boolean => {
  if (!job || !customer || jobAmountDue(job, settings) <= 0) return false;
  if (String(job.paymentStatus || "").toLowerCase() === "paid") return false;
  if (!customer.stripeCustomerId || !customer.savedPaymentMethodId || !settings?.stripePublishableKey) return false;
  const trashRule = job.serviceCategory === "trash_can" && settings?.trashAutoCharge === true;
  const customerRule = !!job.isRecurring && !!customer.autoChargeRecurringJobs;
  return trashRule || customerRule;
};

// Why a job that should be charged on finish (a trash can stop with the
// switch on, or an opted-in customer's repeating job) can't be. null when
// the job isn't meant to be charged, is paid, or can be charged.
// Owner report (2026-12-11): "it's only charging certain people and not
// others" — the ones with no card linked were skipped with no message.
export const autoChargeMissedReason = (job: any, customer: any, settings: any): string | null => {
  if (!job || jobAmountDue(job, settings) <= 0) return null;
  if (String(job.paymentStatus || "").toLowerCase() === "paid") return null;
  const trashRule = job.serviceCategory === "trash_can" && settings?.trashAutoCharge === true;
  const customerRule = !!job.isRecurring && !!customer?.autoChargeRecurringJobs;
  if (!trashRule && !customerRule) return null;
  if (!customer) return "no customer is linked to this job";
  if (!settings?.stripePublishableKey) return "Stripe isn't connected";
  if (!customer.stripeCustomerId || !customer.savedPaymentMethodId) return "no saved card is linked to this customer";
  return null;
};

const claimKey = (job: any) => `crm.autoCharge.${job?.id}`;

export const chargeOnFinish = async (opts: {
  job: any; customer: any; settings: any;
  saveJob: (jobId: string, patch: Partial<Job>) => any;
  toast?: (msg: string, color?: string) => void;
  // The owner tapped "Charge card on file" on an already-finished job (Will,
  // 2026-12-11: "I can't because he's already marked as complete"). Charges
  // any unpaid job with a saved card, whatever the auto-charge switches say.
  manual?: boolean;
}): Promise<"charged" | "skipped" | "failed"> => {
  const { job, customer, settings, saveJob, toast, manual } = opts;
  if (manual) {
    const due = jobAmountDue(job, settings);
    const why = !customer ? "no customer is linked to this job"
      : !settings?.stripePublishableKey ? "Stripe isn't connected"
      : (!customer.stripeCustomerId || !customer.savedPaymentMethodId) ? "no saved card is linked to this customer"
      : due <= 0 ? "this job has no amount"
      : String(job.paymentStatus || "").toLowerCase() === "paid" ? "this job is already paid"
      : null;
    if (why) { toast?.(`Can't charge: ${why}.`, "yellow"); return "skipped"; }
  } else if (!autoChargeEligible(job, customer, settings)) {
    const missed = autoChargeMissedReason(job, customer, settings);
    if (missed) {
      const name = customer ? `${customer.firstName || ""} ${customer.lastName || ""}`.trim() || "this customer" : "this stop";
      await Promise.resolve(saveJob(job.id, {
        tags: Array.from(new Set([...(job.tags || []), "Not charged"])),
        commLog: [...(job.commLog || []), { id: `charge-skip-${Date.now()}`, type: "note" as const, date: localDateStr(), note: `⚠️ Card not charged automatically: ${missed}` }],
      } as any)).catch(() => {});
      toast?.(`Didn't charge ${name}: ${missed}. Marked "Not charged" — save their card or collect another way.`, "yellow");
    }
    return "skipped";
  }
  try { if (localStorage.getItem(claimKey(job))) return "skipped"; localStorage.setItem(claimKey(job), String(Date.now())); } catch { /* private mode */ }
  // This device's copy can be old (a second phone, or the app just woken
  // up): ask the server whether the job was already paid before charging.
  const live = await fetchServerJob(job.id);
  if (live && String(live.paymentStatus || "").toLowerCase() === "paid") return "skipped";
  const priced = jobPriceWithTax(job, settings);
  const amount = priced.total;
  const taxNote = priced.tax > 0 ? ` (includes ${fmt(priced.tax)} sales tax)` : "";
  const day = localDateStr();
  const who = customer.firstName || "the customer";
  try {
    const intent: any = await chargeSavedPaymentMethod(
      customer.stripeCustomerId, customer.savedPaymentMethodId, Math.round(amount * 100), "usd",
      `${job.serviceCategory === "trash_can" ? "Trash can cleaning" : "Service"} ${job.scheduledDate || day} — ${job.address || ""}`.trim(),
      undefined, job.owner_id,
    );
    const status = String(intent?.status || "");
    if (status !== "succeeded" && status !== "processing") throw new Error(status === "requires_action" ? "the card needs the customer to approve it" : `card status: ${status || "unknown"}`);
    await saveJob(job.id, {
      ...(priced.jobPatch || {}),
      paymentStatus: "Paid", paymentType: "Card", amountCollected: amount, pipelineStage: "paid",
      commLog: [...(job.commLog || []), { id: `charge-${Date.now()}`, type: "note" as const, date: day, note: `💳 Charged ${fmt(amount)}${taxNote} to card on file automatically${intent?.id ? ` (${intent.id})` : ""}` }],
    } as any);
    sendPaymentReceipt({
      customerPhone: customer.phone, customerEmail: customer.email, customerFirstName: customer.firstName, customerId: customer.id,
      amountCents: Math.round(amount * 100), description: `Job at ${job.address || ""}`, ownerId: job.owner_id, method: "Card", taxCents: Math.round(priced.tax * 100),
    }).catch(() => {});
    toast?.(`💳 Charged ${who} ${fmt(amount)} on their card ✓`, "green");
    return "charged";
  } catch (e: any) {
    try { localStorage.removeItem(claimKey(job)); } catch { /* private mode */ }
    const reason = e?.message || "unknown error";
    await Promise.resolve(saveJob(job.id, {
      ...(priced.jobPatch || {}),
      paymentStatus: "Pending",
      tags: Array.from(new Set([...(job.tags || []), "Card failed"])),
      commLog: [...(job.commLog || []), { id: `charge-fail-${Date.now()}`, type: "note" as const, date: day, note: `⚠️ Automatic card charge of ${fmt(amount)} failed: ${reason}` }],
    } as any)).catch(() => {});
    toast?.(`Couldn't charge ${who}'s card (${reason}). Marked unpaid with a "Card failed" tag — collect another way.`, "red");
    return "failed";
  }
};
