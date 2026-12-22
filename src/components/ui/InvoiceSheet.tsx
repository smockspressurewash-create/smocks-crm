import { CheckCircle } from "lucide-react";
import { fmt, lineNote } from "../../lib/utils";

// Will (2026-12-22): "it wasn't letting me view the invoice after I send it".
// A read-only invoice, the same layout as the Invoices page's View, so the job
// screens can show the invoice that was sent without leaving the job.
export function InvoiceSheet({ invoice, customer, companyName = "Crew Boss" }: { invoice: any; customer?: any; companyName?: string }) {
  if (!invoice) return null;
  const items: any[] = Array.isArray(invoice.lineItems) ? invoice.lineItems : [];
  return (
    <div className="bg-white text-black rounded-xl p-4 sm:p-6" data-invoice-sheet>
      <div className="flex justify-between items-start gap-3 mb-4 pb-3 border-b-2 border-red-600">
        <div className="text-lg font-bold text-red-700 min-w-0 truncate">{companyName}</div>
        <div className="text-right text-xs text-gray-600 flex-shrink-0">
          <div className="font-bold text-gray-800 text-sm">INVOICE</div>
          <div>#{String(invoice.id || "").slice(-8).toUpperCase()}</div>
          {invoice.invoicedAt && <div>Invoiced {invoice.invoicedAt}</div>}
        </div>
      </div>
      {customer && (
        <div className="mb-4 text-sm">
          <div className="text-gray-500 text-xs uppercase tracking-wider mb-1">Bill to</div>
          <div className="font-semibold">{customer.firstName} {customer.lastName}</div>
          {customer.address && <div className="text-gray-600 text-xs">{customer.address}</div>}
        </div>
      )}
      <table className="w-full text-sm mb-4">
        <thead><tr className="border-b border-gray-300 text-xs uppercase tracking-wider text-gray-500"><th className="text-left py-2">Description</th><th className="text-right py-2 pl-3">Qty</th><th className="text-right py-2 pl-3">Amount</th></tr></thead>
        <tbody>{items.map((li: any) => (
          <tr key={li.id} className="border-b border-gray-100">
            <td className="py-2">{li.description}{lineNote(li) && <div className="text-xs text-gray-500 whitespace-pre-line">{lineNote(li)}</div>}</td>
            <td className="text-right py-2 pl-3">{li.quantity}</td>
            <td className="text-right py-2 pl-3 font-medium">{fmt((Number(li.quantity) || 0) * (Number(li.unitPrice) || 0))}</td>
          </tr>
        ))}</tbody>
      </table>
      <div className="ml-auto w-48 text-sm space-y-1">
        <div className="flex justify-between"><span className="text-gray-600">Subtotal</span><span>{fmt(invoice.subtotal)}</span></div>
        {Number(invoice.discount) > 0 && <div className="flex justify-between text-green-700"><span>Discount</span><span>− {fmt(invoice.discount)}</span></div>}
        <div className="flex justify-between"><span className="text-gray-600">Tax</span><span>{fmt(invoice.tax)}</span></div>
        <div className="flex justify-between font-bold text-base border-t-2 border-red-600 pt-1 text-red-700"><span>Total Due</span><span>{fmt(invoice.total)}</span></div>
      </div>
      {invoice.paidAt && <div className="mt-4 p-2.5 bg-green-50 border border-green-300 rounded-lg text-center text-green-900 text-sm"><CheckCircle size={16} className="inline mb-0.5 mr-1.5" />Paid on {invoice.paidAt}</div>}
    </div>
  );
}
