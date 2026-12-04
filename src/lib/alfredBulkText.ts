// alfredBulkText.ts — the in-app Alfred's "text many customers" send step.
//
// Will (2026-12-04): "I just had Alfred send out a message to all the people
// and I saw he said that it was sent, but when I'm looking in the inbox ...
// it's not showing anything was sent." Alfred wrote "Executing the
// deployment to all 36 clients right now!" without the send ever running,
// then later said the draft "wasn't executed". This file holds the pieces
// that make that impossible, kept free of React so they can be tested:
//   - pickDraftForSend: which draft a send means, and when it must refuse;
//   - sendBulkDraft: sends one by one, records each person's result, and
//     saves every text that went out to the Inbox;
//   - bulkSendReport: the plain result line ("Sent 35 of 36 texts...");
//   - guardBulkReply: Alfred's reply may only say "sent" when a send really
//     ran this turn; otherwise the claim is replaced with the truth.

export interface BulkRecipient { n: number; customerId: string; name: string; firstName?: string; phone: string }
export interface BulkDraft { id: string; message: string; recipients: BulkRecipient[]; createdAt: number; watchReplies?: any; campaignName?: string }
export interface BulkRecipientResult { n: number; customerId: string; name: string; phone: string; status: "sent" | "failed" | "test_mode"; error?: string; sid?: string; inInbox: boolean }
export interface BulkSendSummary { attempted: number; sent: number; failed: number; testMode: number; notInInbox: number; skipped: number; results: BulkRecipientResult[] }

const sameRecipients = (a: BulkDraft, b: BulkDraft) => {
  const x = a.recipients.map(r => r.customerId).sort().join(",");
  return x === b.recipients.map(r => r.customerId).sort().join(",");
};

// `approvedDraftId` is set only by the owner tapping Send on the draft card
// in the chat — never by the model — and counts as the owner's yes.
export function pickDraftForSend(drafts: BulkDraft[], draftId: string | undefined, turnStart: number, approvedDraftId?: string | null): { draft: BulkDraft } | { error: string } {
  const all = [...drafts].sort((a, b) => b.createdAt - a.createdAt);
  if (approvedDraftId) {
    const tapped = all.find(d => d.id === approvedDraftId);
    return tapped ? { draft: tapped } : { error: "That draft isn't here anymore (already sent, cancelled or older than a day). Ask Alfred to draft it again." };
  }
  const seen = all.filter(d => d.createdAt < turnStart);
  const fresh = all.filter(d => d.createdAt >= turnStart);
  const byId = draftId ? all.find(d => d.id === draftId) : undefined;
  const notSeenYet = "Refused: this draft was made in this same reply, so the owner hasn't seen it. Nothing was sent. Show the numbered list and the sample, then stop. The owner can tap Send on the draft card or reply \"send\".";
  if (byId) {
    if (byId.createdAt < turnStart) return { draft: byId };
    // Alfred re-drafted the same text to the same people while handling the
    // owner's "send it": the owner already approved exactly that one.
    const twin = seen.find(d => d.message === byId.message && sameRecipients(d, byId));
    return twin ? { draft: twin } : { error: notSeenYet };
  }
  // A made-up or missing id: the newest draft the owner has seen, unless a
  // different one was just made (then it's unclear which they mean).
  if (fresh.length && !(seen[0] && fresh.every(f => f.message === seen[0].message && sameRecipients(f, seen[0])))) return { error: notSeenYet };
  if (seen[0]) return { draft: seen[0] };
  return { error: "No draft is waiting to be sent. Nothing was sent. Draft it with notify_all_customers, show the owner the list, and wait for their answer." };
}

export function chooseRecipients(draft: BulkDraft, only?: number[], exclude?: number[]): BulkRecipient[] {
  const o = new Set((Array.isArray(only) ? only : []).map(Number));
  const x = new Set((Array.isArray(exclude) ? exclude : []).map(Number));
  return draft.recipients.filter(r => (o.size ? o.has(r.n) : !x.has(r.n)));
}

export const personalize = (message: string, r: BulkRecipient) => String(message).replace(/\{\{\s*first_name\s*\}\}/g, r.firstName || "there");

// Sends to each chosen person (a few at a time), never throws. `send`
// throws on a failed text; `logInbox` resolves false when the Inbox save failed.
export async function sendBulkDraft(draft: BulkDraft, chosen: BulkRecipient[], deps: {
  send: (phone: string, body: string) => Promise<{ sid?: string; testMode?: boolean } | void>;
  logInbox: (r: BulkRecipient, body: string) => Promise<boolean>;
  concurrency?: number; gapMs?: number;
  onProgress?: (done: number, total: number) => void;
}): Promise<BulkSendSummary> {
  const results: BulkRecipientResult[] = [];
  const conc = Math.max(1, Math.min(5, deps.concurrency || 3));
  let done = 0;
  for (let i = 0; i < chosen.length; i += conc) {
    const batch = chosen.slice(i, i + conc);
    const out = await Promise.all(batch.map(async (r): Promise<BulkRecipientResult> => {
      const body = personalize(draft.message, r);
      try {
        const info: any = (await deps.send(r.phone, body)) || {};
        if (info.testMode) return { n: r.n, customerId: r.customerId, name: r.name, phone: r.phone, status: "test_mode", inInbox: false };
        let inInbox = false;
        try { inInbox = await deps.logInbox(r, body); } catch { inInbox = false; }
        return { n: r.n, customerId: r.customerId, name: r.name, phone: r.phone, status: "sent", sid: info.sid, inInbox };
      } catch (e: any) {
        return { n: r.n, customerId: r.customerId, name: r.name, phone: r.phone, status: "failed", error: String(e?.message || e || "unknown error").slice(0, 160), inInbox: false };
      }
    }));
    results.push(...out);
    done += batch.length;
    deps.onProgress?.(done, chosen.length);
    if (deps.gapMs && i + conc < chosen.length) await new Promise(res => setTimeout(res, deps.gapMs));
  }
  results.sort((a, b) => a.n - b.n);
  return {
    attempted: chosen.length,
    sent: results.filter(r => r.status === "sent").length,
    failed: results.filter(r => r.status === "failed").length,
    testMode: results.filter(r => r.status === "test_mode").length,
    notInInbox: results.filter(r => r.status === "sent" && !r.inInbox).length,
    skipped: draft.recipients.length - chosen.length,
    results,
  };
}

export function bulkSendReport(s: BulkSendSummary): string {
  const lines: string[] = [];
  if (s.sent > 0) lines.push(`Sent ${s.sent} of ${s.attempted} text${s.attempted !== 1 ? "s" : ""}.${s.notInInbox < s.sent ? " They're in the Inbox." : ""}`);
  else lines.push(`Nothing was sent: 0 of ${s.attempted} text${s.attempted !== 1 ? "s" : ""} went out.`);
  if (s.failed) {
    const f = s.results.filter(r => r.status === "failed");
    lines.push(`Failed (${s.failed}): ` + f.slice(0, 8).map(r => `${r.n}. ${r.name} (${r.error})`).join("; ") + (f.length > 8 ? `; and ${f.length - 8} more` : ""));
  }
  if (s.testMode) lines.push(`${s.testMode} held back by Testing Mode (test customers aren't really texted).`);
  if (s.notInInbox) lines.push(`${s.notInInbox} went out but couldn't be saved to the Inbox.`);
  if (s.skipped) lines.push(`${s.skipped} left out as you asked.`);
  return lines.join("\n");
}

// ── Reply guard ─────────────────────────────────────────────────────────────
const CLAIM = /\b(has been sent|have been sent|was sent|were sent|been sent|is sent|are sent|sent (it|them|this|that|the|out|to|your|a|an)\b|i sent|i've sent|i have sent|texts? (went|are going|have gone|has gone) out|going out now|(is|are) (being )?(sent|texted)|sending (it|them|this|that|now|out|to|your)|texting (them|everyone|all|your)|executing|executed|dispatch(ed|ing)?|deploy(ed|ing|ment)|blast(ed|ing)? (it|them|out)|on (its|their) way|delivered|went out|all done|done!)/i;
const NOT_A_CLAIM = /\b(not|n't|nothing|never|no one|nobody|none|until|before|once you|after you|when you|if you|ready to|waiting|want me|should i|shall i|tap|reply|say ["“']?send|can i|do you want|would you like)\b/i;

export function claimsBulkSent(text: string): boolean {
  return String(text || "").split(/(?<=[.!?])\s+|\n+/).some(s => CLAIM.test(s) && !NOT_A_CLAIM.test(s));
}

// traces: this turn's tool calls ({ tool, result }). pendingDrafts: how many
// drafts are still waiting. Returns the reply the owner should see.
export function guardBulkReply(text: string, traces: { tool: string; input?: any; result?: any }[], pendingDrafts: number): string {
  const sends = (traces || []).filter(t => t?.tool === "send_bulk_text" || (t?.tool === "approve_pending_action" && t?.result?.result && typeof t.result.result.sent === "number"));
  const ok = sends.map(t => (t.tool === "send_bulk_text" ? t.result : t.result?.result)).filter(r => r && !r.error && typeof r.sent === "number");
  if (ok.length) {
    // A real send ran: the owner sees its real numbers, whatever Alfred wrote.
    const report = ok.map(r => r.report || `Sent ${r.sent}, failed ${r.failed || 0}.`).join("\n");
    const anySent = ok.some(r => r.sent > 0);
    const body = !anySent && claimsBulkSent(text) ? "" : String(text || "").trim();
    return [body, report].filter(Boolean).join("\n\n");
  }
  const bulkTurn = pendingDrafts > 0 || (traces || []).some(t => t?.tool === "notify_all_customers" || t?.tool === "send_bulk_text");
  if (!bulkTurn || !claimsBulkSent(text)) return text;
  const failedSend = sends.map(t => t.result?.error).find(Boolean);
  return [
    "Nothing has been sent yet." + (failedSend ? ` The send didn't run: ${String(failedSend).replace(/^Refused:\s*/i, "")}` : ""),
    pendingDrafts > 0 ? "Tap \"Send\" on the draft card to send it, or reply \"send all\"." : "Ask me to draft the text again and I'll show you the list to approve.",
  ].join(" ");
}
