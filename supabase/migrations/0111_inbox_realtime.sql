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
