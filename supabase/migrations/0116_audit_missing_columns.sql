-- Columns the app and server write but no migration ever created (CRM audit
-- 2026-12-17). Without them PostgREST refuses the whole write:
--   reviews.response              Alfred replying to a review
--   estimates.refundedAmount/At   Stripe and in-app refunds not recorded
--   estimates.paymentProvider,
--   estimates.squarePaymentId     Square charge taken but invoice not marked paid
--   estimates.clientViewedAt      "customer viewed" tracking
--   estimates.sendChannel         how a quote was sent
--   employees.ratingScore         crew rating from the portal
-- All nullable, so nothing existing changes. Safe to run twice; a column
-- that already exists is left as it is.
alter table public.reviews   add column if not exists "response" text;
alter table public.estimates add column if not exists "refundedAmount" numeric;
alter table public.estimates add column if not exists "refundedAt" text;
alter table public.estimates add column if not exists "paymentProvider" text;
alter table public.estimates add column if not exists "squarePaymentId" text;
alter table public.estimates add column if not exists "clientViewedAt" text;
alter table public.estimates add column if not exists "sendChannel" text;
alter table public.employees add column if not exists "ratingScore" numeric;

notify pgrst, 'reload schema';
