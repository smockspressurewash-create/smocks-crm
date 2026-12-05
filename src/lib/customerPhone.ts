// The number to call for a stop's customer.
//
// Owner report 2026-12-05: "on the dashboard half the numbers for clients
// aren't showing... if he wants to quick dial". Screens only read
// customer.phone, but imported customers often have their number in another
// field (mobile, phone2, ...), trash can jobs never carry a phone of their
// own, and a stop's customer can be missing from this phone's saved list.
// Every route screen now uses this (and useStopCustomers for customers this
// device hasn't loaded).
const CUSTOMER_PHONE_FIELDS = ["phone", "mobile", "cell", "cellPhone", "mobilePhone", "phone2", "altPhone", "secondaryPhone", "homePhone", "workPhone"];
const JOB_PHONE_FIELDS = ["phone", "customerPhone", "contactPhone"];
const usable = (v: unknown): string => { const s = String(v ?? "").trim(); return s.replace(/\D/g, "").length >= 7 ? s : ""; };

export const customerPhone = (customer: any, job?: any): string => {
  for (const k of CUSTOMER_PHONE_FIELDS) { const v = usable(customer?.[k]); if (v) return v; }
  for (const k of JOB_PHONE_FIELDS) { const v = usable(job?.[k]); if (v) return v; }
  return "";
};

export const telHref = (phone: string): string => "tel:" + String(phone || "").replace(/[^\d+]/g, "");
