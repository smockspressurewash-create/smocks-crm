// "Alfred for customers" — what Alfred may do when one of Will's customers
// texts in. Saved in app_settings.data.alfredCustomerAgent and read by both
// the Settings panel (AlfredCustomersSection.tsx) and the server
// (functions/api/_lib/alfredCustomerAgent.ts, twilio-sms-webhook.ts), so the
// switch the owner sees is the switch the server obeys. No imports: the
// server bundles this file too.

export type AlfredActMode = "off" | "ask" | "auto";
export type AlfredCustomerScope = "all" | "trash" | "cleaning" | "picked";

export interface AlfredCustomerPerms {
  pricing: boolean;          // answer "how much is…" from the price list
  schedule: boolean;         // answer "when are you coming / when is my pickup"
  reschedule: AlfredActMode; // move a visit to another day
  skip: AlfredActMode;       // skip or cancel a visit
  invoices: AlfredActMode;   // send their unpaid invoice / pay link
}

export interface AlfredCustomerAgentConfig {
  // Master switch. Off = Alfred answers no customer texts at all, whatever
  // the per-customer checkboxes say. Missing = the old behavior (only
  // customers whose own checkbox is on).
  enabled?: boolean;
  scope?: AlfredCustomerScope;
  newCustomersOn?: boolean;
  perms?: Partial<AlfredCustomerPerms>;
}

export const DEFAULT_CUSTOMER_PERMS: AlfredCustomerPerms = {
  pricing: true, schedule: true, reschedule: "ask", skip: "ask", invoices: "ask",
};

const asMode = (v: unknown, fallback: AlfredActMode): AlfredActMode =>
  v === "off" || v === "ask" || v === "auto" ? v : fallback;

// Reads the saved settings. The two older flags (set when Will texts Alfred
// "from now on just confirm reschedules yourself") still count when the
// panel has never been saved.
export function resolveCustomerPerms(data: any): AlfredCustomerPerms {
  const p = (data?.alfredCustomerAgent && typeof data.alfredCustomerAgent === "object" ? data.alfredCustomerAgent.perms : null) || {};
  return {
    pricing: p.pricing !== false,
    schedule: p.schedule !== false,
    reschedule: asMode(p.reschedule, data?.alfredAutoApproveReschedules ? "auto" : "ask"),
    skip: asMode(p.skip, "ask"),
    invoices: asMode(p.invoices, data?.alfredAutoApproveInvoiceSends ? "auto" : "ask"),
  };
}

export function customerAgentConfig(data: any): AlfredCustomerAgentConfig {
  const c = data?.alfredCustomerAgent;
  return c && typeof c === "object" ? c : {};
}

// Settings patch for a perms change. Keeps the two older flags in step so
// Alfred's owner-side memory ("you told me to confirm reschedules myself")
// never disagrees with the panel.
export function permsPatch(data: any, next: AlfredCustomerPerms): Record<string, unknown> {
  return {
    alfredCustomerAgent: { ...customerAgentConfig(data), perms: next },
    alfredAutoApproveReschedules: next.reschedule === "auto",
    alfredAutoApproveInvoiceSends: next.invoices === "auto",
  };
}

// Which kind of customer this is, from their jobs. Trash can stops carry
// serviceCategory "trash_can"; everything else is cleaning work.
export function customerKinds(customerId: string, jobs: any[]): { trash: boolean; cleaning: boolean } {
  let trash = false, cleaning = false;
  for (const j of jobs || []) {
    if (!j || j.customerId !== customerId || j.status === "cancelled") continue;
    const isTrash = j.serviceCategory === "trash_can" || j.serviceCategory === "trashcan" || !!j.isTrashCan;
    if (isTrash) trash = true; else cleaning = true;
    if (trash && cleaning) break;
  }
  return { trash, cleaning };
}

export function inScope(scope: AlfredCustomerScope, kinds: { trash: boolean; cleaning: boolean }): boolean {
  if (scope === "all") return true;
  if (scope === "trash") return kinds.trash;
  if (scope === "cleaning") return kinds.cleaning;
  return false;
}

// Plain-English lines for the panel, one per permission and mode.
export const PERM_TEXT = {
  pricing: {
    label: "Answer pricing questions",
    on: "Alfred tells customers the price from your Services list. If a service has no price there, it says you'll send a quote. It never makes up a number.",
    off: "Alfred won't talk prices. It tells the customer you'll get back to them and texts you.",
  },
  schedule: {
    label: "Answer schedule questions",
    on: "Alfred tells customers when their next visit or pickup is and whether the crew has arrived.",
    off: "Alfred won't look up their schedule. It tells the customer you'll get back to them and texts you.",
  },
  reschedule: {
    label: "Move a visit to another day",
    off: "Alfred never moves visits. It texts you the request instead.",
    ask: "Alfred texts you the new day the customer wants. Nothing moves until you say yes. The customer hears \"let me check with Will.\"",
    auto: "Alfred moves the visit right away, tells the customer it's done and texts you an FYI.",
  },
  skip: {
    label: "Skip or cancel a visit",
    off: "Alfred never skips or cancels. It texts you the request instead.",
    ask: "Alfred texts you that the customer wants to skip. Nothing changes until you say yes.",
    auto: "Alfred skips that one visit right away (a repeating stop moves to its next date; a one-time job is cancelled) and texts you an FYI.",
  },
  invoices: {
    label: "Send invoices and pay links",
    off: "Alfred never sends invoices. It texts you the request instead.",
    ask: "When a customer asks what they owe, Alfred texts you first. You say yes and Alfred sends the pay link.",
    auto: "Alfred texts the customer their unpaid invoice and pay link right away and texts you an FYI.",
  },
} as const;
