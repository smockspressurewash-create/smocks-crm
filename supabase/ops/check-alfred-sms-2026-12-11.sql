-- READ-ONLY. Why didn't Alfred answer Will's text today? Run in project boaqaihymgmrhnjtiqrs.
select 'thread' as what, t.phone as who, t.updated_at::text as at,
       (select string_agg(left(coalesce(m->>'role','?') || ': ' || coalesce(m->>'content', m::text), 160), E'\n')
          from (select m from jsonb_array_elements(t.messages) m offset greatest(jsonb_array_length(t.messages) - 6, 0)) x) as last_messages
from alfred_sms_threads t
where t.phone like '%7173411794%'
union all
select 'twilio hits today', count(*)::text, max(created_at)::text, null from sms_dedupe where created_at > current_date;
