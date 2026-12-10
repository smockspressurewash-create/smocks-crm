-- CrewBoss: every database update from Dec 3-10 in one go.
-- Run in the CrewBoss Supabase project ONLY: its address has boaqaihymgmrhnjtiqrs in it.
-- Safe to run more than once. The last query shows what is installed.


-- ================= supabase/migrations/0109_keep_finished_jobs_finished.sql =================
-- 0109 — A finished job stays finished.
--
-- Owner report (2026-12-03): "whenever someone checks off that they did a
-- trash and cleaning job and comes back into the app, it never saved."
-- Today's data showed finished stops with their finish time saved but their
-- status flipped back to "in_progress": an older copy of the job (from an
-- earlier "I'm here" tap, a second device, or a save replayed after being
-- offline) wrote its old status over the finished one.
--
-- This trigger keeps status 'completed' when an update tries to set it back
-- to 'in_progress' or 'scheduled' while leaving the finish time in place.
-- Reopening a job on purpose still works: the app clears completedAt when it
-- moves a job out of Completed (Jobs page), and that is allowed through.
--
-- Also repairs jobs already hit by this: status 'in_progress' with a finish
-- time saved goes back to 'completed'.
--
-- Safe to run more than once.

create or replace function public.jobs_keep_completed()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'completed'
     and new.status in ('in_progress', 'scheduled')
     and new."completedAt" is not null
     and new."completedAt" is not distinct from old."completedAt" then
    new.status := 'completed';
  end if;
  return new;
end;
$$;

drop trigger if exists jobs_keep_completed on public.jobs;
create trigger jobs_keep_completed
  before update on public.jobs
  for each row execute function public.jobs_keep_completed();

update public.jobs
   set status = 'completed'
 where status = 'in_progress'
   and "completedAt" is not null;

-- ================= supabase/migrations/0110_alfred_new_customers_default_on.sql =================
-- 0110 — "New customers start with Alfred on" (Settings → Alfred for customers).
--
-- Customers are created from many places (the New Customer form, the public
-- lead form, imports, the Inbox, Alfred itself, a texted opt-in keyword).
-- Rather than change every one of them, this trigger turns on
-- customers."alfredAutoRespond" for a brand-new customer row when the
-- owner's settings say so:
--   app_settings.data.alfredCustomerAgent.enabled        = true
--   app_settings.data.alfredCustomerAgent.newCustomersOn = true
--
-- Only real inserts of a NEW id are touched. The app saves existing
-- customers with upsert (insert ... on conflict update), which also fires
-- BEFORE INSERT triggers — the "already exists" check below keeps an
-- existing customer that the owner turned off from being turned back on.
-- Nothing else about the row changes. Turning the setting off stops it.
--
-- Also adds alfred_new_customer_default_installed(), which the Settings
-- panel calls to show whether this has been run.
--
-- Safe to run more than once. Run it in the Supabase SQL Editor of project
-- boaqaihymgmrhnjtiqrs (check the project ref first).

create or replace function public.alfred_default_new_customer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(new."alfredAutoRespond", false) = false
     and new.owner_id is not null
     and not exists (select 1 from public.customers c where c.id = new.id)
     and exists (
       select 1 from public.app_settings s
       where s.owner_id::text = new.owner_id::text
         and s.data -> 'alfredCustomerAgent' -> 'enabled' = 'true'::jsonb
         and s.data -> 'alfredCustomerAgent' -> 'newCustomersOn' = 'true'::jsonb
     ) then
    new."alfredAutoRespond" := true;
  end if;
  return new;
end;
$$;

drop trigger if exists customers_alfred_default_on on public.customers;
create trigger customers_alfred_default_on
  before insert on public.customers
  for each row execute function public.alfred_default_new_customer();

create or replace function public.alfred_new_customer_default_installed()
returns boolean
language sql
stable
as $$ select true $$;

grant execute on function public.alfred_new_customer_default_installed() to anon, authenticated;

-- ================= supabase/migrations/0111_inbox_realtime.sql =================
-- 0111 — Inbox updates live ("the inbox is slow and it's not updating the
-- texts correctly").
--
-- 1. The Inbox subscribes to realtime changes on inbox_threads, but no
--    migration ever added the table to the supabase_realtime publication,
--    so (unless it was switched on by hand in the dashboard) no events were
--    sent and new texts only showed on the next poll. This adds it.
-- 2. The Inbox now asks only for conversations changed since its last
--    check (updated_at). An index keeps that quick with 1,000+ rows.
-- 3. A trigger stamps updated_at on every change, so changes made without
--    setting it (marking read, renaming) are picked up by that check too.
--
-- Nothing is deleted or rewritten. Safe to run more than once. Run it in
-- the Supabase SQL Editor of project boaqaihymgmrhnjtiqrs (check the
-- project ref first).

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'inbox_threads'
  ) then
    alter publication supabase_realtime add table public.inbox_threads;
  end if;
end $$;

create index if not exists inbox_threads_channel_updated_at_idx
  on public.inbox_threads (channel, updated_at);

create or replace function public.inbox_threads_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists inbox_threads_touch_updated_at on public.inbox_threads;
create trigger inbox_threads_touch_updated_at
  before update on public.inbox_threads
  for each row execute function public.inbox_threads_touch_updated_at();

-- ================= supabase/migrations/0113_scheduler_pg_cron.sql =================
-- Background scheduler run by Supabase itself (pg_cron + pg_net).
--
-- Why: the GitHub Actions "Scheduler" workflow asks for every 10 minutes,
-- but GitHub only actually ran it 1-2 times a day, so reminders, trash day
-- texts, bulk texts and birthday texts went out hours late or not at all.
-- Supabase's own cron is on time. This calls the app every 5 minutes:
--   /api/check-reminders  Alfred reminders, trash day texts, missed repeat
--                         visits, next visits, bulk texts, birthday texts
--   /api/run-automations  automations set to "send without asking me"
--                         (only once a key is saved, see step 2)
-- The GitHub workflow stays as a backup. Running both is safe: every text is
-- claimed before it is sent, so an overlapping run never sends it twice.
--
-- WHAT LUKE SETS (Supabase dashboard -> SQL Editor, project boaqaihymgmrhnjtiqrs):
--   1. Run this whole file once. Running it again is fine (it replaces the
--      two jobs instead of adding copies).
--   2. Optional but recommended: pick a long random key, then
--        a. Cloudflare Pages -> smocks-crm -> Settings -> Environment
--           variables (Production): REMINDERS_CRON_SECRET = <the key>
--        b. GitHub repo -> Settings -> Secrets -> Actions:
--           REMINDERS_CRON_SECRET = <the same key>
--        c. here, once:
--             select vault.create_secret('<the same key>', 'crewboss_cron_key');
--           (to change it later:
--             select vault.update_secret(id, '<new key>') from vault.secrets where name = 'crewboss_cron_key';)
--      Without a key, check-reminders still runs (it accepts calls without a
--      key until REMINDERS_CRON_SECRET is set in Cloudflare) and
--      run-automations is skipped. Once the Cloudflare secret is set, the
--      vault key MUST match it or every call gets "Invalid key".
--   3. Only if the site moves off https://smocks-crm.pages.dev:
--        select vault.create_secret('https://your-new-domain', 'crewboss_app_url');
--   4. Optional, Cloudflare Workers Paid plan only: set SUBREQUEST_LIMIT=900
--      in Cloudflare Pages env vars so each run can send more texts at once
--      (default 45 stays under the Free plan's 50).
--
-- Check it's working (a row every 5 minutes, status_code 200):
--   select jobname, schedule, active from cron.job where jobname like 'crewboss-%';
--   select start_time, status, return_message from cron.job_run_details
--     where jobid in (select jobid from cron.job where jobname like 'crewboss-%')
--     order by start_time desc limit 10;
--   select created, status_code, left(content, 300) from net._http_response order by created desc limit 10;
-- Turn it off:
--   select cron.unschedule('crewboss-check-reminders'); select cron.unschedule('crewboss-run-automations');
--
-- No secret is stored in this file; the key lives only in Supabase Vault.
--
-- Also adds log_sms_batch_to_inbox (bottom of this file): the trash day texts
-- copy a whole batch of sent texts to the Inbox in one request instead of one
-- each, so each 5-minute run can send about twice as many. Until this file is
-- run the app falls back to one request per copy.

-- pg_cron must live in its own default schema (pg_catalog); naming another
-- schema fails with "must be installed in schema pg_catalog".
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- Calls one app endpoint. Reads the URL and key from Vault at call time, so
-- changing them needs no re-run of this file. Returns the pg_net request id,
-- or null when skipped.
create or replace function public.crewboss_scheduler_call(p_path text, p_needs_key boolean default false)
returns bigint
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_base text;
  v_key text;
  v_url text;
begin
  select decrypted_secret into v_base from vault.decrypted_secrets where name = 'crewboss_app_url' limit 1;
  v_base := rtrim(coalesce(nullif(trim(v_base), ''), 'https://smocks-crm.pages.dev'), '/');
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'crewboss_cron_key' limit 1;
  v_key := nullif(trim(coalesce(v_key, '')), '');
  if p_needs_key and v_key is null then
    return null; -- e.g. run-automations: nothing to do until a key is saved
  end if;
  v_url := v_base || p_path || case when v_key is null then '' else '?key=' || v_key end;
  return net.http_get(
    url := v_url,
    headers := jsonb_build_object('User-Agent', 'crewboss-pg-cron'),
    timeout_milliseconds := 120000
  );
end;
$$;

-- Only the cron (postgres) runs it; never callable through the API.
revoke all on function public.crewboss_scheduler_call(text, boolean) from public;
revoke all on function public.crewboss_scheduler_call(text, boolean) from anon, authenticated;

-- Replace any earlier copies of these jobs (idempotent).
do $$
declare j record;
begin
  for j in select jobid from cron.job where jobname in ('crewboss-check-reminders', 'crewboss-run-automations') loop
    perform cron.unschedule(j.jobid);
  end loop;
end $$;

select cron.schedule('crewboss-check-reminders', '*/5 * * * *',
  $$select public.crewboss_scheduler_call('/api/check-reminders', false)$$);

-- Offset by 2 minutes so the two calls don't land at the same moment.
select cron.schedule('crewboss-run-automations', '2-59/5 * * * *',
  $$select public.crewboss_scheduler_call('/api/run-automations', true)$$);

-- Copies a batch of already-sent texts to the Inbox in one call (used by
-- functions/api/_lib/trashDayTexts.ts). Same path as one-by-one logging:
-- find_or_create_inbox_thread (0090/0106), so threads match by phone number.
-- p_items: [{ "phone", "name", "customerId", "message": { id, dir, body, ts, status } }]
create or replace function public.log_sms_batch_to_inbox(p_owner_id text, p_items jsonb)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  it jsonb;
  n integer := 0;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'not authorized';
  end if;
  for it in select value from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    perform public.find_or_create_inbox_thread(
      p_owner_id, 'sms', it->>'phone',
      coalesce(nullif(it->>'name', ''), it->>'phone'),
      nullif(it->>'customerId', ''),
      it->'message', false
    );
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke all on function public.log_sms_batch_to_inbox(text, jsonb) from public;
revoke all on function public.log_sms_batch_to_inbox(text, jsonb) from anon, authenticated;
grant execute on function public.log_sms_batch_to_inbox(text, jsonb) to service_role;

-- ================= supabase/migrations/0114_claude_connector.sql =================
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

-- ================= Check: every row should say true =================
select 'right project (has CrewBoss tables)' as item, exists(select 1 from information_schema.tables where table_schema='public' and table_name='owner_secrets') as ok
union all select '0109 finished jobs stay finished', exists(select 1 from pg_trigger where tgname='jobs_keep_completed')
union all select '0110 Alfred on for new customers', exists(select 1 from pg_trigger where tgname='customers_alfred_default_on')
union all select '0111 inbox updates live', exists(select 1 from pg_trigger where tgname='inbox_threads_touch_updated_at')
union all select '0113 scheduler every 5 min', exists(select 1 from cron.job where jobname='crewboss-check-reminders')
union all select '0114 Connect your Claude', exists(select 1 from information_schema.columns where table_name='owner_secrets' and column_name='claude_connector_key_hash');
