# Template port queue

Changes made in CrewBoss that should also go into the generic template (`F0rger123/crm-starter`). Add one line per change (date, commit, what). A session with access to both repos ports them and deletes the line.

- 2026-12-10 Connect your Claude: owner makes a private link in Settings → Alfred (owner-secrets-action create/revoke/status, hash only, migration 0114) and adds it to their own Claude as a custom connector; functions/api/mcp/[key].ts serves Alfred's owner tools over MCP (JSON-RPC, JSON replies) through the same executeTool, so capability switches and autonomy apply. Test: scripts/e2e/claude-connector.mjs.
- Campaigns: tap a saved campaign to edit its message, send date/time and recipients (CampaignEditModal.tsx); a sent one opens as a copy. CampaignScheduler now saves `subject` and `recipientCount`.
- 2026-12-22 Invoices from a finished job: owner dashboard's job screen gets Send/Resend Invoice and View Invoice (JobDetailView invoice/onSendInvoice props), the Jobs popup gets View Invoice (new ui/InvoiceSheet.tsx, read-only invoice).
- 2026-12-22 Send Invoice on the Dashboard and the Invoices page texts the invoice link when the customer has a phone but no email (it used to refuse); InvoicePreviewModal says so first (`textTo`). Test: scripts/e2e/invoice-by-text.cjs.
