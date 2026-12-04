// What a job costs the customer, with sales tax.
//
// Owner request (2026-12-02): "make sure the invoices have sales tax... make
// sure that it's charging sales tax." Many jobs (most trash can stops) were
// priced before sales tax was turned on, so they carry no tax, and every
// invoice or card charge made from them left the tax off. This works out the
// price with tax for any job:
//   - a job that already has its tax: as saved;
//   - a job priced with tax explicitly off (taxRate 0): no tax;
//   - otherwise the business's sales tax (Settings → Business rate, 6% if
//     unset) is added on top of the price after discounts, unless sales tax
//     is switched off for trash can cleanings (Trash Cans → Settings).
// `jobPatch` (when tax was added) saves the tax on the job too, so the job,
// its invoice and its card charge all show the same total.
import { jobTaxSplit, taxOf } from "./jobWrite";
import { computeDiscountsTotal } from "./utils";
import { defaultTaxRate } from "../components/ui/SalesTaxControl";

export interface JobPrice { subtotal: number; discount: number; tax: number; total: number; rate: number; taxAdded: boolean; jobPatch?: Record<string, any> }

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export function jobPriceWithTax(job: any, settings: any): JobPrice {
  const sp = jobTaxSplit(job);
  const discount = r2(computeDiscountsTotal(job?.discounts, sp.subtotal));
  const base = Math.max(0, r2(sp.subtotal - discount));
  if (sp.tax > 0) {
    const rate = Number(job?.taxRate) > 0 ? Number(job.taxRate) : (sp.subtotal > 0 ? r2(sp.tax / Math.max(0.01, base) * 100) : 0);
    return { subtotal: sp.subtotal, discount, tax: sp.tax, total: r2(base + sp.tax), rate, taxAdded: false };
  }
  const explicitlyOff = job?.taxRate === 0 || job?.taxRate === "0";
  const trashOff = job?.serviceCategory === "trash_can" && settings?.trashCanTaxOn === false;
  if (explicitlyOff || trashOff || base <= 0) return { subtotal: sp.subtotal, discount, tax: 0, total: base, rate: 0, taxAdded: false };
  const rate = Number(job?.taxRate) > 0 ? Number(job.taxRate) : defaultTaxRate(settings);
  const tax = taxOf(base, rate);
  return {
    subtotal: sp.subtotal, discount, tax, total: r2(base + tax), rate, taxAdded: true,
    // Same shape the Trash Cans page saves: amount = price before discount + tax.
    jobPatch: { amount: r2(sp.subtotal + tax), tax, taxRate: rate },
  };
}

// ─── Unsent invoices made before sales tax was on ──────────────────────────
// Will (2026-12-04): "Sales tax still not showing for some. I did it on the
// one screen, but it doesn't seem to like automatically do it for
// everything." Invoices made before jobPriceWithTax existed carry no tax, and
// the only fix was "+ Add 6% sales tax" one invoice at a time. These helpers
// find the invoices that are still safe to change (never sent, viewed or
// paid in any way we can see) so the owner can add the tax to all of them
// with one tap. Money records the customer already has are never touched.

export interface InvoiceTaxFix { id: string; customerId: string; before: number; base: number; tax: number; total: number; rate: number }

const num = (v: any) => Number(v) || 0;

// True when the invoice has reached the customer, or money came in on it.
export function invoiceLockedForTax(inv: any, job: any, customerJobs: any[] = []): boolean {
  if (!inv || !inv.invoiced || inv.deletedAt) return true;
  if (inv.paidAt || String(inv.status || "") === "paid") return true;
  if (num(inv.partialPaid) > 0 || num(inv.paidDeposit) > 0 || num(inv.paidFull) > 0 || inv.depositPaidAt || inv.stripePaymentIntentId) return true;
  if (inv.sentAt || inv.sendChannel || inv.viewed || inv.viewedAt || inv.clientViewedAt) return true;
  if (job) {
    if (job.invoiceSentAt) return true;
    if (String(job.paymentStatus || "").toLowerCase() === "paid") return true;
  } else if (!inv.standalone) {
    // Old invoices made from a job without a link back to it: if one of the
    // customer's jobs was marked "invoice sent" that day or later, assume it
    // was this one and leave it alone.
    const day = String(inv.invoicedAt || inv.createdAt || "").slice(0, 10);
    if (customerJobs.some((j: any) => j?.invoiceSentAt && (!day || String(j.invoiceSentAt).slice(0, 10) >= day))) return true;
  }
  return false;
}

// The tax to add to one unsent invoice, or null when it should stay as is
// (already taxed, sent/paid, or tax is off for that job / trash cans).
export function invoiceTaxFix(inv: any, job: any, settings: any, customerJobs: any[] = []): InvoiceTaxFix | null {
  if (num(inv?.tax) > 0) return null;
  if (invoiceLockedForTax(inv, job, customerJobs)) return null;
  if (job && (job.taxRate === 0 || job.taxRate === "0")) return null;
  if (settings?.trashCanTaxOn === false) {
    if (job ? job.serviceCategory === "trash_can" : customerJobs.some((j: any) => j?.serviceCategory === "trash_can")) return null;
  }
  const sub = num(inv.subtotal);
  const base = r2(Math.max(0, sub > 0 ? sub - num(inv.discount) : num(inv.total)));
  if (base <= 0) return null;
  const rate = Number(job?.taxRate) > 0 ? Number(job.taxRate) : defaultTaxRate(settings);
  const tax = taxOf(base, rate);
  if (tax <= 0) return null;
  return { id: inv.id, customerId: inv.customerId, before: num(inv.total), base, tax, total: r2(base + tax), rate };
}

export function unsentInvoicesMissingTax(estimates: any[], jobs: any[], settings: any): InvoiceTaxFix[] {
  const jobsById = new Map<string, any>();
  const jobsByCustomer = new Map<string, any[]>();
  for (const j of jobs || []) {
    if (!j?.id) continue;
    jobsById.set(j.id, j);
    const list = jobsByCustomer.get(j.customerId) || [];
    list.push(j);
    jobsByCustomer.set(j.customerId, list);
  }
  const out: InvoiceTaxFix[] = [];
  for (const inv of estimates || []) {
    if (!inv?.invoiced) continue;
    const fix = invoiceTaxFix(inv, inv.jobId ? jobsById.get(inv.jobId) || null : null, settings, jobsByCustomer.get(inv.customerId) || []);
    if (fix) out.push(fix);
  }
  return out;
}
