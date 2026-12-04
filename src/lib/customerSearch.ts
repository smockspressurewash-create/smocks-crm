// One customer-search rule for every search box (top bar, Customers page,
// customer pickers, Inbox, Jobs, Quotes).
//
// BUG FIX (crew report: "he's in the list, I can literally see him, but he
// doesn't come up when I search"). Each box had its own matcher, and most
// glued the fields into one string and looked for the whole typed text in
// it. That missed a customer when:
//  - the name had an extra space ("John  Smith", "Smith " from an import),
//  - the words were typed in another order ("Smith John"),
//  - the record is a couple ("Beverly/Wayne Smith", "Beverly & Wayne") and
//    you typed "Wayne Smith",
//  - the name is only in `company` / `name` (shown in the list, never
//    searched),
//  - the phone was typed differently than stored ("7175551234" vs
//    "(717) 555-1234", or with a leading 1),
//  - a field was empty, so the text held "undefined"/"null",
//  - curly vs straight apostrophes or accents ("O’Brien", "José").
// Now every typed word must appear somewhere in the customer's name,
// company, email, phone or address (any order), and a
// number matches the phone by digits only.
//
// Pure functions, no imports — scripts/check-customer-search.mjs runs them
// under plain node.

/** Lowercase, strip accents, unify apostrophes, turn punctuation into spaces. */
export function normalizeSearchText(value: unknown): string {
  if (value == null) return "";
  let s = String(value);
  try { s = s.normalize("NFKD").replace(/[̀-ͯ]/g, ""); } catch { /* old engines */ }
  return s
    .toLowerCase()
    .replace(/[‘’ʼ`']/g, "") // O'Brien / O’Brien -> obrien
    .replace(/[^a-z0-9@]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Digits only, US leading 1 dropped from 11-digit numbers. */
export function phoneDigits(value: unknown): string {
  const d = String(value ?? "").replace(/\D/g, "");
  return d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
}

/** The name shown for a customer, with the same fallbacks the lists use. */
export function customerDisplayName(c: any): string {
  if (!c) return "";
  const full = `${c.firstName ?? c.first_name ?? ""} ${c.lastName ?? c.last_name ?? ""}`.replace(/\s+/g, " ").trim();
  return full || String(c.name || c.company || c.companyName || "").trim() || String(c.phone || c.email || "").trim();
}

function customerPhones(c: any): string[] {
  const out: string[] = [];
  for (const p of [c?.phone, c?.phone2, c?.altPhone, c?.secondaryPhone, c?.mobile]) {
    const d = phoneDigits(p);
    if (d) out.push(d);
  }
  return out;
}

/** Everything a search looks at, normalized once. Cached per customer object. */
const textCache = new WeakMap<object, { text: string; compact: string; phones: string[] }>();
function searchFields(c: any): { text: string; compact: string; phones: string[] } {
  if (c && typeof c === "object") {
    const hit = textCache.get(c);
    if (hit) return hit;
  }
  const addresses = Array.isArray(c?.addresses) ? c.addresses.map((a: any) => [a?.address, a?.label, a?.city].filter(Boolean).join(" ")) : [];
  const text = normalizeSearchText([
    c?.firstName, c?.lastName, c?.first_name, c?.last_name, c?.name, c?.company, c?.companyName,
    c?.email, c?.phone, c?.address, c?.city, c?.zip, ...addresses,
  ].filter(v => v != null && v !== "").join(" "));
  const entry = { text, compact: text.replace(/ /g, ""), phones: customerPhones(c) };
  if (c && typeof c === "object") textCache.set(c, entry);
  return entry;
}

/**
 * True when every word of `query` is found in the customer's fields (any
 * order), or the query is a phone number (3+ digits, no letters) found in
 * one of the customer's phone numbers. An empty query matches everyone.
 */
export function customerMatchesSearch(c: any, query: string): boolean {
  const q = normalizeSearchText(query);
  if (!q) return true;
  const f = searchFields(c);
  const hasLetters = /[a-z]/.test(q);
  const digits = String(query || "").replace(/\D/g, "");
  if (!hasLetters && digits.length >= 3) {
    const qd = phoneDigits(digits);
    if (f.phones.some(p => p.includes(qd) || p.includes(digits))) return true;
  }
  const words = q.split(" ");
  // A word may also match across a missing space ("mcdonald" vs "Mc Donald").
  return words.every(w => f.text.includes(w) || f.compact.includes(w));
}

/**
 * Ranks matches so the obvious one comes first: exact name, then name
 * starts with what you typed, then a word of the name starts with it,
 * then anything else that matched. Stable for equal scores.
 */
export function customerSearchScore(c: any, query: string): number {
  const q = normalizeSearchText(query);
  if (!q) return 0;
  const name = normalizeSearchText(customerDisplayName(c));
  if (name === q) return 0;
  if (name.startsWith(q)) return 1;
  const words = q.split(" ");
  const nameWords = name.split(" ");
  if (words.every(w => nameWords.some(n => n.startsWith(w)))) return 2;
  if (words.every(w => name.includes(w))) return 3;
  return 4;
}

/** Filter + rank a customer list. `limit` caps the result (0 = no cap). */
export function searchCustomers<T = any>(customers: T[], query: string, limit = 0): T[] {
  const list = Array.isArray(customers) ? customers : [];
  if (!normalizeSearchText(query)) return limit ? list.slice(0, limit) : list.slice();
  const scored: { c: T; s: number; i: number }[] = [];
  list.forEach((c, i) => { if (customerMatchesSearch(c, query)) scored.push({ c, s: customerSearchScore(c, query), i }); });
  scored.sort((a, b) => a.s - b.s || a.i - b.i);
  const out = scored.map(x => x.c);
  return limit ? out.slice(0, limit) : out;
}

/** Generic "every typed word appears in this text" check, same normalizing. */
export function textMatchesSearch(text: unknown, query: string): boolean {
  const q = normalizeSearchText(query);
  if (!q) return true;
  const t = normalizeSearchText(text);
  const compact = t.replace(/ /g, "");
  return q.split(" ").every(w => t.includes(w) || compact.includes(w));
}

// Picking a customer in the top-bar search opens that customer's file on
// the Customers page (it used to just open the page, leaving you to find
// him again). The request is kept until the Customers page has the
// customer loaded, so it also works when the page mounts after the click.
export const OPEN_CUSTOMER_EVENT = "crewboss:open-customer";
let pendingOpenCustomerId: string | null = null;
export function requestOpenCustomer(id: string): void {
  pendingOpenCustomerId = id || null;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(OPEN_CUSTOMER_EVENT));
}
/** Returns the waiting customer if `find` can resolve it, and clears the request. */
export function takePendingOpenCustomer<T>(find: (id: string) => T | undefined | null): T | null {
  if (!pendingOpenCustomerId) return null;
  const hit = find(pendingOpenCustomerId);
  if (!hit) return null;
  pendingOpenCustomerId = null;
  return hit;
}
