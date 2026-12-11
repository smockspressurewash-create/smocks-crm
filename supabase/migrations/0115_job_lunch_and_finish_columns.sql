-- Job columns the app writes but no migration ever created (owner report
-- 2026-12-11: finishing some trash stops failed with "Could not find the
-- 'lunchStartAt' column of 'jobs' in the schema cache"). The finish save
-- clears lunchStartAt, so on a database without it the whole save was
-- refused, the stop stayed open and its card wasn't charged. All nullable,
-- so nothing existing changes. Safe to run twice.
alter table public.jobs add column if not exists "lunchStartAt" bigint;
alter table public.jobs add column if not exists "lunchMinutes" numeric;
alter table public.jobs add column if not exists "lunchExceeded" boolean;
alter table public.jobs add column if not exists "cancelledAt" text;
alter table public.jobs add column if not exists "paidAt" text;
alter table public.jobs add column if not exists "clockOutAt" bigint;
alter table public.jobs add column if not exists "onMyWaySentAt" text;
alter table public.jobs add column if not exists "signOffTerms" text;

notify pgrst, 'reload schema';
