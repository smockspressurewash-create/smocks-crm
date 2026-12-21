# Template port queue

Changes made in CrewBoss that should also go into the generic template (`F0rger123/crm-starter`). Add one line per change (date, commit, what). A session with access to both repos ports them and deletes the line.

- 2026-12-10 Connect your Claude: owner makes a private link in Settings → Alfred (owner-secrets-action create/revoke/status, hash only, migration 0114) and adds it to their own Claude as a custom connector; functions/api/mcp/[key].ts serves Alfred's owner tools over MCP (JSON-RPC, JSON replies) through the same executeTool, so capability switches and autonomy apply. Test: scripts/e2e/claude-connector.mjs.
- Campaigns: tap a saved campaign to edit its message, send date/time and recipients (CampaignEditModal.tsx); a sent one opens as a copy. CampaignScheduler now saves `subject` and `recipientCount`.
- 2026-12-17..21 Audit fixes to port (skip 4657519, a CrewBoss-only choice to hide job sections, and 4212f4c, CrewBoss ops SQL). One line per commit; `git show <commit>` for the diff:
  - 5694750 Owner text when a customer texts and no push reached them (`notifyInboxSms` setting, push returns delivered count, drops dead subscriptions).
  - 409ed2e Claude connector: hides approve/decline/autonomy/vacation tools, text limit across calls, 503 on owner lookup failure.
  - b152725 Alfred texting: webhook waits up to 10s for the reply, 36s watchdog, 30s agent deadline; health check reads Twilio alerts and number/phone mismatches.
  - 2ccb3ce Mark Paid checks the save; crew portal loads jobs in pages of 1000; migration 0116 (missing columns).
  - f459aae Complete & Invoice button; edit invoices; Alfred send_estimate `invoice` choice.
  - ae0a46b Text clock-out writes the shift day; local dates for promos/week starts; calendar and merge saves checked.
  - df74ed5 Texting Alfred tools: get_estimate_breakdown, apply_discount_to_estimate, update_job_price.
  - 510d244 Stripe Connect only with a platform key; charge refuses another business's invoice; public trash signup hardened; MCP batches run one at a time.
  - d0066db Texting Alfred uses the business time zone (prompt, today(), reminders).
  - b0f575c Complete & Invoice uses finishPatch/bookNextVisit; Send Invoice resends the unpaid one; invoice edit price sync; Alfred create_invoice jobId; in-app schedule_job needs a date.
  - 3429f06 Crew finish texts after the save; inbox double-send guard; customer panel refresh.
  - d488a78 Crew app: auto-charge marks paid, server wins for clock/hours, deleted jobs drop, shared next-visit booking, lunch to job break, week hours; payroll `paidHours` rule.
  - b082e3f Quote approval saves its job; trash route partial saves; inbox read/delete checks, merge moves threads; first name only.
  - dfa7cd8 Alfred ambiguous names ask, server-side job filters, send_estimate unpaid only; `_lib/businessDate.ts` for payment/lead dates.
