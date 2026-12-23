# Browser checks (Playwright, mocked backend)

Drive the real app in Chrome with Supabase and `/api/*` mocked, so nothing touches production data. Screenshots land in `<os temp>/crewboss-e2e/`.

```bash
npm run dev -- --port 5181 --host 127.0.0.1     # in another terminal (or background)
node scripts/e2e/<script>.cjs http://127.0.0.1:5181
```

Needs Google Chrome installed (`channel: "chrome"`); GitHub's ubuntu runners have it.

| Script | Checks |
|---|---|
| `smock-est.cjs` | Public quote/invoice links (`#/estimate/ID`) on desktop + phone: no crash (React #310), Pay vs Review & Sign, Paid in full |
| `smock-flow.cjs` | Quote: sign → "pay after service", and decline |
| `smock-pay.cjs` | Balance after deposit and deposit payments send the right `payType` / amount to `/api/stripe-action` |
| `smock-dep1.cjs` | $1 quote with 50% deposit, tax, flat deposit — amounts shown and sent (cents) |
| `smock-emp.cjs` | Employee signed in on the device opens a customer link; sign-out when the logout request fails |
| `smock-builder.cjs` | Owner → Quotes → New on a phone: horizontal overflow, AI pricing "Add", deposit display |
| `cockpit-preview.cjs` | A Cockpit preview link signs in from its one-time token, opens the right screen, no pop-ups, Preview bar (run vite on 5182; uses cockpit-*.localhost) |
| `cockpit-ui.cjs` | Alfred Cockpit visible after reload for the owner email, card states (question, approval, progress, preview, live) |
| `lead-embed.cjs` | Lead form embedded in an iframe on another origin submits with the business id |
| `customer-import.cjs` | Customer CSV import: column matching, merge into an existing customer, imports stay customers (not leads) by default |
| `bulk-delete.cjs` | Deleting 1,000+ customers goes out in batches and nothing comes back after a reload |
| `owner-screens.cjs` | Desktop + phone: Jobs day clock bar / tap card to open / work details only on the owner's own job; Inbox customer-file pop-up + Edit; vehicle fields + problem log; Accountability (no meditation); Lead Intake select all → Move to Customers |
| `voice-note.cjs` | Alfred chat voice note with Chrome's fake mic, desktop + phone: records, Stop works, audio reaches /api/alfred-transcribe, transcript shows, Send puts it in the chat |
| `client-portal.cjs` | Customer portal, desktop + phone: invite link pre-fills sign-up and opens the account, Coupons tab shows the unused coupon and its expiry, past jobs, business search ranks the right business first and Connect opens it |
| `estimate-builder.cjs` | Quotes → New with 1,500 customers, desktop + phone: search-and-pick a customer, add a line, two background syncs (fake clock) — customer and line stay, Save explains what's missing and saves for the right customer |
| `alfred-customers.cjs` | Settings → Alfred for customers, phone + desktop, demo customers: master switch turns Alfred on for all (owner-scoped bulk write, rows checked), trash-only scope, one-by-one pick, permission modes saved to settings, master off writes no customers. `SHOTS=1` saves Will's guide screenshots |
| `customer-agent.mjs` | Customer-facing Alfred (`_lib/alfredCustomerAgent.ts`) with fake Claude/Twilio/Supabase: ask-first requests, switches that are off, skip on its own, empty save not reported as done, no $0 prices, all models down, conversation context |
| `inbox-search.cjs` | 1,300 customers / 1,200 conversations, desktop + phone (reads capped at 1,000 rows like the server): Customers search and top-bar search find a customer past row 1,000 with a messy name or a phone typed any way (top bar opens his file); Inbox shows a conversation past row 1,000, previews its newest message, finds it by phone, and a new text on the server shows without a reload and without re-downloading every conversation |
| `route-day.cjs` | Will's trash route day at 390px on two devices sharing one fake database (`lib/fake-supabase.cjs`, slow and dropped requests on purpose): Optimize saves the order at once; order kept after reloads, refreshes and on the second device; stops finished out of order / on two devices / with an old screen stay finished on the server and on screen ("x/9 done" right after a reload); a refresh that left before a finish never puts the old copy back; a Finish with no signal is kept and sent later (never "in progress" with a finish time); a stop added mid-day goes where it adds the least driving with a time between its neighbours; tap-to-call on every stop, alt phone fields, customers this phone hasn't loaded, no button label cut off at 390px; yesterday's bad rows repaired / one "started but never marked done" prompt. **Run it against a production build** (`npx vite build --outDir <tmp>/dist && npx vite preview --outDir <tmp>/dist --port 5182`): dev mode's StrictMode runs state updates twice, which hid the stale-refresh bug |
| `invoice-by-text.cjs` | Send Invoice from the Dashboard job screen and the Invoices page, desktop + phone: a customer with only a phone number gets the invoice link by text (saved to the Inbox, one invoice, job marked sent); one with an email still goes by email |
| `route-day-logic.mjs` | Plain functions, no browser: route order with times like "9:30" vs "10:00", placing a new stop between its neighbours, next stop for "on my way", two different addresses on one map spot, refresh-vs-local-edit rules, stuck/finished-but-open stop helpers, phone fields for quick dial, saves kept with no signal. Pass an older `src/lib` folder to see what that code fails |
| `tax-and-bulk-text.mjs` | Plain functions, no browser: sales tax on job prices and the "add sales tax to unsent invoices" picks (sent / viewed / paid / tax-off left alone); Alfred bulk texts: draft must be seen first (or Send tapped), per-person sent/failed counts, sent texts saved to the Inbox, "Executing… right now!" with no send replaced by "Nothing has been sent yet" |
| `trash-audit-dates.mjs` | Trash can audit, plain functions: quarterly (13-week) dates over the new year and clock changes, app and scheduler agree, one-time moves (`usual-cycle:` tag) earlier and later, the trash day picker, the next visit's copy (kept / dropped fields), Skip |
| `trash-audit-server.mjs` | Trash can audit, the scheduler (`_lib/trashDayTexts.ts`) against a fake Supabase REST API: missed stops rolled forward (finished, started, Cans not out and leftover rows left alone), next visits booked for finished / started / flipped-back visits (once), evening and day-of texts (time windows, one per customer, none for started or finished stops) |
| `trash-audit-finish.mjs` | Trash can audit, finishing a stop: "next visit already booked?" check, next visit booked once and clean, card charge with trash sales tax (never twice), Cans not out (one charge, one text, second device, fee flagged when it can't charge), Jobs page swipe / bulk and Crew page use the same finish |
| `trash-audit-calendar.mjs` | Trash can audit: Google Calendar moves the event of a visit the scheduler moved to its next date; finished visits' events are left alone |
| `trash-audit-signup.mjs` | Trash can audit, public signup (`public-data.ts` `submit_trashcan_signup`) with a fake REST API: route day by ZIP / town, else the least busy real route day (no lone stops, leftovers not counted), later visits in the cycle week |
| `trash-audit-page.mjs` | Trash can audit, the Trash Cans page without a browser (the page function with a small stand-in for React state, buttons pressed by calling their onClick, an in-memory Supabase): Upcoming Visits and Route days counts, customer card and trash day picker, Move day, Take Off / Put Back on Schedule, 13-week repeat kept on edit, fees needing collection |

The `trash-audit-*` scripts take `--old` to run the same checks on the code before the audit fixes (the merge-base with `master`, or `AUDIT_BASE=<commit>`): the checks that fail there are the audit's findings.

Pattern for a new check: copy the closest script. The mocked owner session is seeded into `localStorage` (`sb-boaqaihymgmrhnjtiqrs-auth-token`) or created through the login form; `ctx.route(/boaqaihymgmrhnjtiqrs\.supabase\.co/ …)` answers REST calls (return the owner `employees` row so `resolveUserRole` says owner).
