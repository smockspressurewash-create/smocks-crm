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
