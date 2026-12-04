# Lab cleaning rota (`cleaning.html`)

A private page (not linked from User Tools; people open `https://harigroup.orgchem.iisc.ac.in/cleaning.html` directly).
Same Supabase project and **same single login** as the booking and invoice portals, same Gmail sender.

## What it does
* Two labs, **E222** and **E224**, each with its own places. Every member belongs to one lab (set by the admin) and is only drawn for places in that lab.
* **The system draws the places automatically and randomly. Nobody, not even the admin, can assign or edit a place** (the database has no policy for it).
* Within a round nobody repeats a place: a place's round is complete when every active member of the lab has been given it once, then the next round starts. If there are fewer members than places (or someone is on leave) a person can get two places on one date, only when unavoidable.
* The admin chooses the cleaning weekday once (Admin Panel > Settings); it continues every week until changed. Holidays can be marked.
* One button, "I Have Cleaned This Place", signs off (undo within 30 minutes). Deadline: 12:00 noon on the cleaning day.
* Adding a member sends **no** email. The mail icon in the Members table sends a "set your password" link when the person has no login yet.

## E-mails (Indian time)
| When | Who gets it |
|---|---|
| Evening before, 6:00 PM | the group address (`harigroup@iisc.ac.in`, editable in Settings): who cleans what, finish before 12:00 noon |
| Cleaning day, 8:45 AM | the group address: reminder, same list |
| After 12:00 noon, not signed off | **only that person**, every evening 6:00 PM and every morning 8:45 AM until they sign off |

The draw happens at 6:00 PM the evening before the cleaning day, just before the group mail. Each mail is sent once per date (log table `cl_mail_log`).

## One-time set-up
1. SQL Editor: run `_docs/cleaning-setup.sql` (needs the invoice/booking SQL already run). Enable the `pg_cron` and `pg_net` extensions if the editor asks.
2. Edge Functions: create **cleaning-mail** from `supabase/functions/cleaning-mail/index.ts` (Verify JWT **OFF**) and redeploy **portal-invite** from `supabase/functions/portal-invite/index.ts` (it now knows the `cleaning` app). The secrets `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `WEBHOOK_SECRET` are the same as for portal-notify.
3. SQL Editor, last lines of the setup file: store the webhook secret (`cl_private`) and add the first admin in `cl_members`.
4. Authentication > URL Configuration: add `https://harigroup.orgchem.iisc.ac.in/cleaning.html` to the Redirect URLs.
5. Open the page, Admin Panel: add places and members, choose the cleaning day.

## Files
`cleaning.html`, `js/portal/cleaning.js`, `css/cleaning.css`, `_docs/cleaning-setup.sql`, `supabase/functions/cleaning-mail/index.ts`.

## Cancel or reschedule a cleaning day (admin)

Run `_docs/cleaning-reschedule.sql` once in the Supabase SQL Editor (after `cleaning-setup.sql`).
Admin Panel > Settings > **Upcoming Cleanings** lists the next cleaning days. Each has **Cancel** (skips that one day, nothing is drawn or emailed, the weekly rhythm continues) and **Reschedule** (moves that one day to a new date; places already drawn move with it). **Put Back** returns a moved day to its usual date. A cancelled day can be restored under Cancelled Days & Holidays. Changing the weekday clears one-off moves. No email is sent when a day is cancelled or moved.
