-- 0114 — "Connect your Claude" (Settings → Alfred).
-- The owner's own Claude (phone app, claude.ai, Claude Code) can work the CRM
-- through a private link: /api/mcp/<key>. Only a SHA-256 hash of the key is
-- stored, in owner_secrets (service-role only, no one can read it from the
-- app). Making a new link or turning it off replaces or clears the hash, so
-- the old link stops working at once.
-- Safe to run more than once. Nothing is deleted.

alter table public.owner_secrets add column if not exists claude_connector_key_hash text;
alter table public.owner_secrets add column if not exists claude_connector_created_at timestamptz;

create unique index if not exists owner_secrets_claude_connector_key_hash_idx
  on public.owner_secrets (claude_connector_key_hash)
  where claude_connector_key_hash is not null;
