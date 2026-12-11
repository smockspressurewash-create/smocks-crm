-- READ-ONLY check (changes nothing). Run in Supabase project boaqaihymgmrhnjtiqrs.
-- Why do Jane Samuel's and Karen G's Friday stops refuse to save?

-- 1) Today's trash stops for those two, with their owner and status.
select j.id, c."firstName", c."lastName", j."scheduledDate", j."scheduledTime", j.status,
       j."completedAt", j.owner_id, c.owner_id as customer_owner_id,
       (select owner_id from app_settings limit 1) as app_owner_id
from jobs j join customers c on c.id = j."customerId"
where j."serviceCategory" = 'trash_can'
  and j."scheduledDate" between '2026-12-10' and '2026-12-12'
  and ((c."firstName" ilike 'jane%' and c."lastName" ilike 'samuel%') or c."firstName" ilike 'karen%')
order by c."lastName", j."scheduledDate";

-- 2) Every rule on the jobs table (an extra one could let the app see a stop it can't change).
select policyname, cmd, permissive, qual, with_check from pg_policies where tablename = 'jobs';

-- 3) Triggers on jobs.
select tgname, pg_get_triggerdef(t.oid) from pg_trigger t join pg_class r on r.oid = t.tgrelid
where r.relname = 'jobs' and not tgisinternal;
