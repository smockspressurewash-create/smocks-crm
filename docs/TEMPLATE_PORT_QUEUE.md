# Template port queue

Changes made in CrewBoss that should also go into the generic template (`F0rger123/crm-starter`). Add one line per change (date, commit, what). A session with access to both repos ports them and deletes the line.

- 2026-12-10 Connect your Claude: owner makes a private link in Settings → Alfred (owner-secrets-action create/revoke/status, hash only, migration 0114) and adds it to their own Claude as a custom connector; functions/api/mcp/[key].ts serves Alfred's owner tools over MCP (JSON-RPC, JSON replies) through the same executeTool, so capability switches and autonomy apply. Test: scripts/e2e/claude-connector.mjs.
2026-12-11 | Alfred style switch always wins over per-chat saved style | AlfredPage.tsx/App.tsx personality fix (generic)
