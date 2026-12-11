-- Run ALL of this in Supabase project boaqaihymgmrhnjtiqrs (SQL editor). Part 1 adds 3 missing tables; part 2 only reads.
-- ===== PART 1: create the 3 missing tables (safe to run twice) =====

-- 0097_manual_budget_entries.sql

create table if not exists public.manual_budget_entries (
  id text primary key,
  owner_id text not null,
  kind text not null check (kind in ('income', 'expense')),
  category text not null default 'misc',
  label text not null default '',
  amount numeric not null default 0,
  date date not null default current_date,
  created_at timestamptz not null default now()
);
create index if not exists manual_budget_entries_owner_id_idx on public.manual_budget_entries (owner_id);

alter table public.manual_budget_entries enable row level security;
drop policy if exists manual_budget_entries_owner_scoped on public.manual_budget_entries;
create policy manual_budget_entries_owner_scoped on public.manual_budget_entries
  for all
  using (owner_id = current_owner_id())
  with check (owner_id = current_owner_id());

-- 0099_alfred_actions_log.sql
create table if not exists public.alfred_actions_log (
  id text primary key,
  owner_id text not null,
  tool_name text not null,
  label text not null,
  undo_kind text not null,
  undo_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  undone_at timestamptz
);
alter table public.alfred_actions_log enable row level security;

drop policy if exists alfred_actions_log_owner_scoped on public.alfred_actions_log;
create policy alfred_actions_log_owner_scoped on public.alfred_actions_log for all
  using (owner_id = current_owner_id())
  with check (owner_id = current_owner_id());

create index if not exists alfred_actions_log_owner_created_idx on public.alfred_actions_log (owner_id, created_at desc);

-- 0104_employee_shift_days.sql
create table if not exists public.employee_shift_days (
  owner_id text not null,
  employee_id text not null,
  date date not null,
  hours numeric not null default 0 check (hours >= 0 and hours <= 24),
  first_clock_in timestamptz,
  last_clock_out timestamptz,
  source text not null default 'app',
  updated_at timestamptz not null default now(),
  primary key (employee_id, date)
);
create index if not exists employee_shift_days_owner_date_idx on public.employee_shift_days (owner_id, date);

alter table public.employee_shift_days enable row level security;
drop policy if exists employee_shift_days_owner_scoped on public.employee_shift_days;
create policy employee_shift_days_owner_scoped on public.employee_shift_days for all
  using (owner_id = current_owner_id()::text)
  with check (owner_id = current_owner_id()::text);

notify pgrst, 'reload schema';


-- ===== PART 2: read-only check of the two stops that won't save =====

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
