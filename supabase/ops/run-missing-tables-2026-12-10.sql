-- Run in Supabase project boaqaihymgmrhnjtiqrs (CrewBoss). Safe to run twice.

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

select to_regclass('public.manual_budget_entries') is not null as budget_ok, to_regclass('public.alfred_actions_log') is not null as actions_ok, to_regclass('public.employee_shift_days') is not null as shifts_ok;
