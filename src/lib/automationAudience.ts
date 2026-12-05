// Who an automation workflow texts/emails. Shared by the in-app engine
// (hooks/useAutomationEngine.ts), the background runner
// (functions/api/run-automations.ts) and the workflow editor, so all three
// apply the exact same rule.
//
// Stored on the automation as two flags (older workflows already have them):
//   includeTrashCans — also runs for trash can stops (off by default)
//   onlyTrashCans    — runs ONLY for trash can customers
export type AutomationAudience = "cleaning" | "everyone" | "trash";

export const AUDIENCE_OPTIONS: { value: AutomationAudience; label: string; hint: string }[] = [
  { value: "cleaning", label: "Cleaning customers (skip trash cans)", hint: "Trash can stops are left out. This is the default." },
  { value: "everyone", label: "Everyone (cleaning + trash cans)", hint: "Runs for cleaning jobs and trash can stops." },
  { value: "trash", label: "Trash can customers only", hint: "Only trash can customers get it. Cleaning customers never do." },
];

export function audienceOf(a: any): AutomationAudience {
  if (a?.onlyTrashCans) return "trash";
  if (a?.includeTrashCans) return "everyone";
  return "cleaning";
}

export function audienceFlags(aud: AutomationAudience): { includeTrashCans: boolean; onlyTrashCans: boolean } {
  if (aud === "trash") return { includeTrashCans: true, onlyTrashCans: true };
  if (aud === "everyone") return { includeTrashCans: true, onlyTrashCans: false };
  return { includeTrashCans: false, onlyTrashCans: false };
}

// Same test the rest of the app uses (lib/utils.ts normalizeJob,
// alfredCustomerPerms.customerKinds), tolerant of the raw DB row's casing
// because the server runner reads rows straight from Postgres.
export function isTrashJob(j: any): boolean {
  if (!j) return false;
  const cat = j.serviceCategory ?? j.servicecategory;
  return cat === "trash_can" || cat === "trashcan" || !!j.isTrashCan;
}

// A trash can customer: has jobs on file and every one of them (not counting
// cancelled ones) is trash can service. Someone with any cleaning work is not,
// so a "trash can customers only" text never reaches a cleaning customer.
export function isTrashCustomer(customerId: string | undefined | null, jobs: any[] = []): boolean {
  if (!customerId) return false;
  const mine = (jobs || []).filter(j => j && j.customerId === customerId && j.status !== "cancelled");
  return mine.length > 0 && mine.every(isTrashJob);
}

// Does this automation reach this candidate? A candidate tied to a job is
// judged by that job; one with no job (birthday, re-engage…) by the customer.
export function automationReaches(auto: any, cand: { job?: any; customer?: any }, jobs: any[] = []): boolean {
  const aud = audienceOf(auto);
  if (cand?.job) {
    const trash = isTrashJob(cand.job);
    if (aud === "trash") return trash;
    if (aud === "cleaning") return !trash;
    return true;
  }
  if (aud === "trash") return isTrashCustomer(cand?.customer?.id, jobs);
  return true;
}
