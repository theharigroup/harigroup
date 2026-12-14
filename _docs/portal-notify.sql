-- E-mail triggers for BOTH portals (run in the invoice_management Supabase project SQL editor).
-- 1) Deploy the Edge Function "portal-notify" (Verify JWT OFF) and set its secrets first.
-- 2) Store the same long random text you set as WEBHOOK_SECRET in the private table (last lines of this file).
--    The secret lives in a table nobody can read through the API, never inside this file or in the function text.
-- Mail is sent in the background (pg_net): if Gmail is down the booking / invoice is still saved.
create extension if not exists pg_net with schema extensions;

-- private key/value store: RLS on and no policy = unreadable from the API (the same table cleaning-setup.sql uses)
create table if not exists public.cl_private (k text primary key, v text not null);
alter table public.cl_private enable row level security;
revoke all on public.cl_private from anon, authenticated;

create or replace function public.portal_notify() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare k text := tg_argv[0]; s text := (select p.v from public.cl_private p where p.k = 'webhook_secret');
begin
  if s is null then raise notice 'cl_private.webhook_secret is not set: no mail sent'; return new; end if;
  if (k = 'booking' and to_jsonb(new) ->> 'kind' = 'booking') or k = 'invoice' then
    perform net.http_post(
      url     := 'https://kknmrxopxnhirntmnwhb.supabase.co/functions/v1/portal-notify',
      headers := jsonb_build_object('Content-Type','application/json','x-webhook-secret', s),
      body    := jsonb_build_object('kind', k, 'type', tg_op, 'record', to_jsonb(new),
                   'old_record', case when tg_op = 'UPDATE' then to_jsonb(old) else null end));
  end if;
  return new;
end $$;

drop trigger if exists bk_notify on public.bookings;
create trigger bk_notify after insert or update on public.bookings
  for each row execute function public.portal_notify('booking');

drop trigger if exists inv_notify on public.invoices;
create trigger inv_notify after insert or update on public.invoices
  for each row execute function public.portal_notify('invoice');

-- 3) Run this line ONCE by hand (put the real secret in place of the text), then never save the real secret in a file:
-- insert into public.cl_private (k, v) values ('webhook_secret', 'SAME_TEXT_AS_WEBHOOK_SECRET') on conflict (k) do update set v = excluded.v;
