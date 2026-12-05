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
