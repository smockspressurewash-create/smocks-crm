// Counts outbound requests (Supabase, Twilio...) made by one call of a
// Cloudflare function.
//
// BUG FIX (2026-12-05) — /api/check-reminders failed with "HTTP 500, error
// code: 1101" whenever trash day texts had real work. Cloudflare allows a
// fixed number of outbound requests per call (50 on the Free plan); the
// trash texts used ~4 per customer, so the 13th text or so hit the limit and
// every request after that threw "Too many subrequests". The trash code
// swallowed those errors, then an unguarded read later in check-reminders
// threw and Cloudflare answered 1101. Each stage now spends from one shared
// budget and stops before it runs out; what's left goes out on the next run.
export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export class BudgetExhausted extends Error {
  constructor() { super("Request budget for this run is used up; the rest goes out next run."); this.name = "BudgetExhausted"; }
}

export type SubrequestBudget = {
  readonly limit: number;
  /** Requests made so far. */
  used(): number;
  /** Requests still allowed. */
  left(): number;
  /** True when `n` more requests fit. */
  has(n?: number): boolean;
  /** fetch() that counts, and throws BudgetExhausted instead of going over. */
  fetch: FetchFn;
};

export function createSubrequestBudget(limit: number, base: FetchFn = (u, i) => fetch(u, i)): SubrequestBudget {
  let used = 0;
  return {
    limit,
    used: () => used,
    left: () => Math.max(0, limit - used),
    has: (n = 1) => used + n <= limit,
    fetch: (input, init) => {
      if (used >= limit) return Promise.reject(new BudgetExhausted());
      used++;
      return base(input, init);
    },
  };
}

/** No limit (callers that don't pass a budget keep their old behaviour). */
export const unlimitedBudget = (): SubrequestBudget => createSubrequestBudget(Number.MAX_SAFE_INTEGER);
