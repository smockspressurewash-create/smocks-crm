-- READ-ONLY. Why doesn't Alfred answer Will's texts? Run in project boaqaihymgmrhnjtiqrs.
-- Each row answers one question. Nothing here changes data.

-- 1. Is "Text Alfred from my phone" on, and is Will's number the one Alfred listens to?
select '1 settings' as check_name,
       owner_id::text as owner,
       concat('alfredSmsEnabled=', coalesce(data->>'alfredSmsEnabled', 'not set'),
              ' | myPhone ends ', right(regexp_replace(coalesce(data->>'myPhone', ''), '\D', '', 'g'), 4),
              ' | extra numbers ', coalesce(jsonb_array_length(case when jsonb_typeof(data->'alfredExtraPhones') = 'array' then data->'alfredExtraPhones' end), 0),
              ' | arrival texts ', coalesce(data->>'arrivalTextOwner', 'on (default)'),
              ' | twilioFrom ends ', right(regexp_replace(coalesce(data->>'twilioFrom', ''), '\D', '', 'g'), 4)) as detail
from app_settings
where data->>'twilioFrom' is not null

union all
-- 2. Did Twilio deliver ANY incoming text to the app today? 0 = the business
--    number's incoming-text webhook doesn't point at the app.
select '2 twilio hits today', null, concat(count(*), ' texts, last at ', coalesce(max(created_at)::text, 'never'))
from sms_dedupe where created_at > current_date

union all
-- 3. Did Will's text land in the Inbox as a CUSTOMER text? Yes = Alfred
--    didn't recognize his number as the owner's (see row 1).
select '3 inbox thread for Will', id, concat('updated ', updated_at::text, ' | messages ', jsonb_array_length(messages))
from inbox_threads where regexp_replace(coalesce(contact_phone, ''), '\D', '', 'g') like '%7173411794'

union all
-- 4. Alfred's own conversation with Will: when it last changed.
select '4 alfred thread for Will', phone, concat('updated ', updated_at::text, ' | messages ', jsonb_array_length(messages))
from alfred_sms_threads where regexp_replace(coalesce(phone, ''), '\D', '', 'g') like '%7173411794';
