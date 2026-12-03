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
