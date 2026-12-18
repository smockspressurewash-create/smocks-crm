-- Read-only. Where do the owner's texts to Alfred stop? One row per day, then one row per business number.
-- passed_webhook = 0           -> Twilio never got through (403 signature / number not matched). Run "Check Alfred's connections".
-- will_in_as_customer > 0      -> owner's number treated as a customer.
-- will_in_as_owner > 0 and agent_finished = 0 -> Alfred cut off before replying (fixed in b152725).
-- agent_finished > 0 and reply_sent = 0       -> Twilio refused the reply.
with w as (select '7173411794'::text d),
ib as (select t.contact_name, m from inbox_threads t, jsonb_array_elements(t.messages) m
       where right(regexp_replace(coalesce(t.contact_phone,''),'\D','','g'),10)=(select d from w) and (m->>'ts') ~ '^\d+$'),
al as (select m from alfred_sms_threads t, jsonb_array_elements(t.messages) m
       where right(regexp_replace(coalesce(t.phone,''),'\D','','g'),10)=(select d from w) and (m->>'ts') ~ '^\d+$')
select v.day::text as day,
 (select count(*) from sms_dedupe where (created_at at time zone 'America/New_York')::date=v.day) passed_webhook,
 (select count(*) from ib where m->>'dir'='in' and contact_name='You' and (to_timestamp((m->>'ts')::bigint/1000.0) at time zone 'America/New_York')::date=v.day) will_in_as_owner,
 (select count(*) from ib where m->>'dir'='in' and contact_name<>'You' and (to_timestamp((m->>'ts')::bigint/1000.0) at time zone 'America/New_York')::date=v.day) will_in_as_customer,
 (select count(*) from al where m->>'role'='assistant' and (to_timestamp((m->>'ts')::bigint/1000.0) at time zone 'America/New_York')::date=v.day) agent_finished,
 (select count(*) from ib where m->>'via'='alfred' and (to_timestamp((m->>'ts')::bigint/1000.0) at time zone 'America/New_York')::date=v.day) reply_sent
from (values (date '2026-12-11'),(date '2026-12-12'),(date '2026-12-17')) v(day);

-- Per business number: rows sharing it, Alfred texting on, SID starts with AC, token saved, Settings number = Twilio-keys number.
select count(*) over (partition by right(regexp_replace(s.data->>'twilioFrom','\D','','g'),10)) as rows_sharing_number,
 (s.data->>'alfredSmsEnabled') as alfred_texting_on,
 left(coalesce(o.twilio_account_sid,'--'),2)='AC' as sid_is_ac,
 o.twilio_auth_token is not null as token_saved,
 right(regexp_replace(coalesce(o.twilio_from_number,''),'\D','','g'),10)=right(regexp_replace(s.data->>'twilioFrom','\D','','g'),10) as numbers_match
from app_settings s left join owner_secrets o using(owner_id) where s.data->>'twilioFrom' is not null;
