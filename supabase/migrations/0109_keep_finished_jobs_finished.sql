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
