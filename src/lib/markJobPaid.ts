// Mark a finished job paid by hand and send the customer a receipt.
//
// Will (2026-12-05): "instead of mark sent, it should say mark paid and then
// I put in how they paid via Venmo, cc, check, cash, etc. ... And then it
// sends a receipt automatically." Used by the "Mark paid" button next to
// "Send invoice" on the home page and the Invoices page. Saves the job the
// same way lib/autoCharge.ts does after a card charge.
import { sendPaymentReceipt } from "./stripe";
import { localDateStr, fmt, withTimeout } from "./utils";
import { jobPriceWithTax } from "./salesTax";

export const PAY_METHODS = ["Venmo", "Card", "Check", "Cash", "Zelle", "Other"] as const;

export const markJobPaidByHand = async (opts: {
  job: any; customer: any; settings: any; method: string; ownerId?: string;
  // Saves the patch; resolves to a Supabase-style result ({ error } on failure).
  saveJob: (jobId: string, patch: any) => Promise<any>;
  toast?: (msg: string, color?: string) => void;
}): Promise<boolean> => {
  const { job, customer, settings, method, ownerId, saveJob, toast } = opts;
  const priced = jobPriceWithTax(job, settings);
  const amount = priced.total;
  const day = localDateStr();
  const who = customer?.firstName || "the customer";
  const patch: any = {
    ...(priced.jobPatch || {}),
    paymentStatus: "Paid", paymentType: method, amountCollected: amount, pipelineStage: "paid",
    commLog: [...(job.commLog || []), { id: `paid-${Date.now()}`, type: "note" as const, date: day, note: `✅ Marked paid by hand — ${fmt(amount)} by ${method}` }],
  };
  let r: any;
  try { r = await withTimeout(Promise.resolve(saveJob(job.id, patch)), 15000, "Mark paid"); }
  catch (e: any) { r = { error: e }; }
  if (r?.error) { toast?.("Couldn't mark it paid — " + (r.error?.message || "unknown error"), "red"); return false; }
  toast?.(`Marked ${who} paid — ${fmt(amount)} by ${method} ✓`, "green");

  if (!customer?.phone && !customer?.email) { toast?.("No receipt sent — no phone or email on file. The payment is saved.", "yellow"); return true; }
  try {
    const sent: any = await withTimeout(sendPaymentReceipt({
      customerPhone: customer.phone, customerEmail: customer.email, customerFirstName: customer.firstName, customerId: customer.id,
      amountCents: Math.round(amount * 100), description: `Job at ${job.address || ""}`.trim(), ownerId: ownerId || job.owner_id,
      method, taxCents: Math.round(priced.tax * 100),
    }), 20000, "Receipt");
    toast?.(`Receipt sent to ${who} by ${sent?.channel === "email" ? "email" : "text"} ✓`, "green");
  } catch (e: any) {
    toast?.(`Receipt didn't send (${e?.message || "unknown error"}). The payment is still saved.`, "red");
  }
  return true;
};
