-- =====================================================================================
-- Lab cleaning rota: tables, Row Level Security, automatic random draw, e-mail schedule.
-- Run ONCE in Supabase > SQL Editor of the invoice_management project (same project as booking / invoice).
-- Run AFTER invoice-admin.sql, booking-setup.sql and single-login-setup.sql.
-- Before running, deploy the Edge Function "cleaning-mail" and set the secret, see _docs/cleaning-setup.md.
-- =====================================================================================
-- Rules enforced by the database (the web page only shows things):
--   * Two labs only: E222 and E224. Every member belongs to ONE lab (set by the admin) and is drawn only for places there.
--   * Places are drawn AUTOMATICALLY and RANDOMLY by cl_draw(). Nobody (not even the admin) has any permission to
--     insert, change or delete an assignment: there is no policy for it. Only the security-definer functions below write.
--   * A member is never given a place they already did in the current round of that place. A round of a place is complete
--     when every active member of the lab has been given it once; then the next round starts.
--   * A person signs off their own place with cl_mark_done(); undo within 30 minutes (admin can reopen any, for mistakes).
--   * All times are Indian Standard Time. Deadline is 12:00 noon on the cleaning day.
-- =====================================================================================
create extension if not exists pg_net with schema extensions;

-- 1) Tables -----------------------------------------------------------------------------
create table if not exists public.cl_members (
  email       text primary key check (email = lower(email)),
  name        text not null check (length(name) between 1 and 80),
  lab         text not null check (lab in ('E222','E224')),
  role        text not null default 'member' check (role in ('member','admin')),
  status      text not null default 'active' check (status in ('active','disabled')),
  leave_until date,                              -- on leave up to and including this day
  created_at  timestamptz not null default now()
);
create table if not exists public.cl_places (
  id         uuid primary key default gen_random_uuid(),
  lab        text not null check (lab in ('E222','E224')),
  name       text not null check (length(btrim(name)) between 1 and 80),
  active     boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  unique (lab, name)
);
create table if not exists public.cl_settings (
  id          int primary key default 1 check (id = 1),
  clean_dow   int not null default 6 check (clean_dow between 0 and 6),     -- 0 = Sunday ... 6 = Saturday
  group_email text not null default 'harigroup@iisc.ac.in' check (group_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')
);
insert into public.cl_settings (id) values (1) on conflict do nothing;
create table if not exists public.cl_holidays (
  day  date primary key,
  note text check (note is null or length(note) <= 80)
);
create table if not exists public.cl_assignments (
  id          uuid primary key default gen_random_uuid(),
  clean_date  date not null,
  lab         text not null check (lab in ('E222','E224')),
  place_id    uuid not null references public.cl_places(id),
  place_name  text not null,
  member_email text not null,
  member_name text not null,
  round_no    int  not null default 1,
  done_at     timestamptz,
  created_at  timestamptz not null default now(),
  unique (clean_date, place_id)
);
create index if not exists cl_asg_date   on public.cl_assignments (clean_date);
create index if not exists cl_asg_member on public.cl_assignments (member_email, clean_date);
create index if not exists cl_asg_place  on public.cl_assignments (place_id, round_no);
create table if not exists public.cl_mail_log (key text primary key, sent_at timestamptz not null default now());
create table if not exists public.cl_private  (k text primary key, v text not null);   -- holds the webhook secret; no policy = unreadable

-- 2) Helpers ----------------------------------------------------------------------------
create or replace function public.cl_today() returns date language sql stable as $$ select (now() at time zone 'Asia/Kolkata')::date $$;
create or replace function public.cl_is_member() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from cl_members where email = lower(auth.jwt() ->> 'email') and status = 'active') $$;
create or replace function public.cl_is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from cl_members where email = lower(auth.jwt() ->> 'email') and status = 'active' and role = 'admin') $$;

-- 3) Row Level Security -----------------------------------------------------------------
alter table public.cl_members     enable row level security;
alter table public.cl_places      enable row level security;
alter table public.cl_settings    enable row level security;
alter table public.cl_holidays    enable row level security;
alter table public.cl_assignments enable row level security;
alter table public.cl_mail_log    enable row level security;
alter table public.cl_private     enable row level security;
revoke all on public.cl_members, public.cl_places, public.cl_settings, public.cl_holidays, public.cl_assignments, public.cl_mail_log, public.cl_private from anon, authenticated;
grant select, insert, update, delete on public.cl_members to authenticated;
grant select, insert, update on public.cl_places to authenticated;
grant select, update on public.cl_settings to authenticated;
grant select, insert, delete on public.cl_holidays to authenticated;
grant select on public.cl_assignments to authenticated;     -- read only: nobody can write assignments directly

drop policy if exists cl_members_read on public.cl_members;
create policy cl_members_read on public.cl_members for select to authenticated
  using (public.cl_is_admin() or email = lower(auth.jwt() ->> 'email'));
drop policy if exists cl_members_admin on public.cl_members;
create policy cl_members_admin on public.cl_members for all to authenticated
  using (public.cl_is_admin()) with check (public.cl_is_admin());
drop policy if exists cl_places_read on public.cl_places;
create policy cl_places_read on public.cl_places for select to authenticated using (public.cl_is_member());
drop policy if exists cl_places_ins on public.cl_places;
create policy cl_places_ins on public.cl_places for insert to authenticated with check (public.cl_is_admin());
drop policy if exists cl_places_upd on public.cl_places;
create policy cl_places_upd on public.cl_places for update to authenticated using (public.cl_is_admin()) with check (public.cl_is_admin());
drop policy if exists cl_settings_read on public.cl_settings;
create policy cl_settings_read on public.cl_settings for select to authenticated using (public.cl_is_member());
drop policy if exists cl_settings_upd on public.cl_settings;
create policy cl_settings_upd on public.cl_settings for update to authenticated using (public.cl_is_admin()) with check (public.cl_is_admin());
drop policy if exists cl_holidays_read on public.cl_holidays;
create policy cl_holidays_read on public.cl_holidays for select to authenticated using (public.cl_is_member());
drop policy if exists cl_holidays_ins on public.cl_holidays;
create policy cl_holidays_ins on public.cl_holidays for insert to authenticated with check (public.cl_is_admin());
drop policy if exists cl_holidays_del on public.cl_holidays;
create policy cl_holidays_del on public.cl_holidays for delete to authenticated using (public.cl_is_admin());
drop policy if exists cl_asg_read on public.cl_assignments;
create policy cl_asg_read on public.cl_assignments for select to authenticated using (public.cl_is_member());
-- (no insert / update / delete policy on cl_assignments on purpose)

-- 4) Keep at least one active admin ------------------------------------------------------
create or replace function public.cl_member_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.email is distinct from old.email then
    if tg_op = 'UPDATE' then raise exception 'The email of a member cannot be changed. Delete and add again.'; end if;
  end if;
  if old.role = 'admin' and old.status = 'active' and (tg_op = 'DELETE' or new.role <> 'admin' or new.status <> 'active') then
    if not exists (select 1 from cl_members where role = 'admin' and status = 'active' and email <> old.email) then
      raise exception 'At least one active admin is required.';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists cl_member_guard on public.cl_members;
create trigger cl_member_guard before update or delete on public.cl_members for each row execute function public.cl_member_guard();

-- 5) Next cleaning date (admin chooses the weekday; it stays until changed) ----------------
create or replace function public.cl_next_date() returns date language sql stable security definer set search_path = public as $$
  select d from (select public.cl_today() + g as d from generate_series(0, 40) g) x
  where extract(dow from d)::int = (select clean_dow from cl_settings where id = 1)
    and not exists (select 1 from cl_holidays h where h.day = x.d)
  order by d limit 1 $$;

-- 6) The automatic random draw -----------------------------------------------------------
-- For every place of a lab: members who have not yet done that place in its current round are the candidates
-- (members on leave are skipped and keep their turn). Several random attempts are made so that, whenever possible,
-- one person gets only one place; people with the fewest past cleanings are preferred when there are more
-- members than places. Not callable by logged-in users: only the scheduled jobs run it.
create or replace function public.cl_draw(p_date date) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  l text; n int := 0; np int; att int;
  allm text[]; freem text[]; pool text[];
  pr record; w record;
  r int; done_m text[]; elig text[]; v_cand text[];
  used text[]; asg jsonb; uniq int; pick text; sc numeric; best_sc numeric; best jsonb;
begin
  if exists (select 1 from cl_assignments where clean_date = p_date) then return 0; end if;
  if exists (select 1 from cl_holidays where day = p_date) then return 0; end if;
  drop table if exists cl_w;
  create temp table cl_w (place_id uuid, place_name text, rnd int, cand text[]) on commit drop;
  foreach l in array array['E222','E224'] loop
    truncate cl_w;
    select coalesce(array_agg(email order by email), '{}') into allm from cl_members where lab = l and status = 'active';
    select coalesce(array_agg(email order by email), '{}') into freem from cl_members
      where lab = l and status = 'active' and (leave_until is null or leave_until < p_date);
    if cardinality(freem) = 0 then continue; end if;
    for pr in select id, name from cl_places where lab = l and active order by sort_order, name loop
      r := coalesce((select max(round_no) from cl_assignments where place_id = pr.id), 1);
      select coalesce(array_agg(member_email), '{}') into done_m from cl_assignments where place_id = pr.id and round_no = r;
      elig := array(select e from unnest(allm) e where not (e = any(done_m)));
      if cardinality(elig) = 0 then r := r + 1; elig := allm; end if;           -- everyone has done it: next round
      v_cand := array(select e from unnest(elig) e where e = any(freem));
      if cardinality(v_cand) = 0 then v_cand := freem; end if;                        -- only people on leave were left: take anyone present
      insert into cl_w values (pr.id, pr.name, r, v_cand);
    end loop;
    select count(*) into np from cl_w;
    if np = 0 then continue; end if;
    best_sc := -1; best := '{}'::jsonb;
    for att in 1..40 loop
      used := '{}'; asg := '{}'::jsonb; uniq := 0;
      pool := array(select e from unnest(freem) e
                    order by (select count(*) from cl_assignments a where a.member_email = e), random() limit np);
      for w in select * from cl_w order by cardinality(cand), random() loop
        pick := (select e from unnest(w.cand) e where not (e = any(used)) and e = any(pool) order by random() limit 1);
        if pick is null then pick := (select e from unnest(w.cand) e where not (e = any(used)) order by random() limit 1); end if;
        if pick is not null then
          uniq := uniq + 1; used := used || pick;
        else                                                                       -- forced: fewer people than places
          pick := (select e from unnest(w.cand) e
                   order by (select count(*) from jsonb_each_text(asg) j where j.value = e), random() limit 1);
        end if;
        asg := asg || jsonb_build_object(w.place_id::text, pick);
      end loop;
      sc := uniq * 1000 + random() * 100;
      if sc > best_sc then best_sc := sc; best := asg; end if;
    end loop;
    for w in select * from cl_w loop
      pick := best ->> (w.place_id::text);
      if pick is null then continue; end if;
      insert into cl_assignments (clean_date, lab, place_id, place_name, member_email, member_name, round_no)
        select p_date, l, w.place_id, w.place_name, m.email, m.name, w.rnd from cl_members m where m.email = pick;
      n := n + 1;
    end loop;
  end loop;
  return n;
end $$;

-- 7) If a member is switched off / put on leave / removed after the draw, the system picks someone else ----
create or replace function public.cl_reassign_upcoming() returns trigger language plpgsql security definer set search_path = public as $$
declare a record; repl text; gone text := coalesce(old.email, new.email);
begin
  if tg_op = 'UPDATE' and new.status = 'active' and (new.leave_until is null or new.leave_until < cl_today()) and new.lab = old.lab then return new; end if;
  for a in select * from cl_assignments where member_email = gone and clean_date > cl_today() and done_at is null loop
    repl := (select m.email from cl_members m
             where m.lab = a.lab and m.status = 'active' and m.email <> gone and (m.leave_until is null or m.leave_until < a.clean_date)
               and not exists (select 1 from cl_assignments x where x.clean_date = a.clean_date and x.member_email = m.email)
             order by (case when exists (select 1 from cl_assignments y where y.place_id = a.place_id and y.round_no = a.round_no and y.member_email = m.email) then 1 else 0 end), random() limit 1);
    if repl is null then
      repl := (select m.email from cl_members m
               where m.lab = a.lab and m.status = 'active' and m.email <> gone and (m.leave_until is null or m.leave_until < a.clean_date)
               order by random() limit 1);
    end if;
    if repl is null then delete from cl_assignments where id = a.id;
    else update cl_assignments set member_email = repl, member_name = (select name from cl_members where email = repl) where id = a.id;
    end if;
  end loop;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists cl_reassign_upcoming on public.cl_members;
create trigger cl_reassign_upcoming after update or delete on public.cl_members for each row execute function public.cl_reassign_upcoming();

-- 7b) If the admin changes the weekday, or adds a holiday on a drawn date, the not-yet-done upcoming draw is cleared; the system draws again --------
create or replace function public.cl_settings_changed() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.clean_dow is distinct from old.clean_dow then
    delete from cl_assignments where clean_date >= cl_today() and done_at is null and extract(dow from clean_date)::int <> new.clean_dow;
  end if;
  return new;
end $$;
drop trigger if exists cl_settings_changed on public.cl_settings;
create trigger cl_settings_changed after update on public.cl_settings for each row execute function public.cl_settings_changed();
create or replace function public.cl_holiday_added() returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from cl_assignments where clean_date = new.day and done_at is null;
  return new;
end $$;
drop trigger if exists cl_holiday_added on public.cl_holidays;
create trigger cl_holiday_added after insert on public.cl_holidays for each row execute function public.cl_holiday_added();

-- 8) Sign-off ------------------------------------------------------------------------------
create or replace function public.cl_mark_done(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare a cl_assignments;
begin
  select * into a from cl_assignments where id = p_id;
  if not found or a.member_email <> lower(auth.jwt() ->> 'email') then raise exception 'This is not your cleaning.'; end if;
  if a.clean_date > cl_today() then raise exception 'You can sign off on the cleaning day.'; end if;
  if a.done_at is not null then return; end if;
  update cl_assignments set done_at = now() where id = p_id;
end $$;
create or replace function public.cl_undo_done(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare a cl_assignments;
begin
  select * into a from cl_assignments where id = p_id;
  if not found or a.done_at is null then return; end if;
  if cl_is_admin() or (a.member_email = lower(auth.jwt() ->> 'email') and a.done_at > now() - interval '30 minutes') then
    update cl_assignments set done_at = null where id = p_id;
  else raise exception 'A sign-off can only be undone within 30 minutes. Ask the admin.'; end if;
end $$;
-- the page asks the system to draw when a draw is due (e.g. right after the admin changes the weekday); it never chooses people
create or replace function public.cl_sync() returns void language plpgsql security definer set search_path = public as $$
declare nd date := cl_next_date();
begin
  if not cl_is_member() then raise exception 'Not allowed.'; end if;
  if nd is not null and nd - cl_today() <= 1 then perform cl_draw(nd); end if;
end $$;

-- 9) E-mail jobs ---------------------------------------------------------------------------
create or replace function public.cl_post(payload jsonb) returns void language plpgsql security definer set search_path = public, extensions as $$
declare s text := (select v from cl_private where k = 'webhook_secret');
begin
  if s is null then raise notice 'cl_private.webhook_secret is not set: no mail sent'; return; end if;
  perform net.http_post(url := 'https://kknmrxopxnhirntmnwhb.supabase.co/functions/v1/cleaning-mail',
    headers := jsonb_build_object('Content-Type','application/json','x-webhook-secret', s), body := payload);
end $$;

-- p_slot = 'evening' (6:00 PM IST) or 'morning' (8:45 AM IST)
create or replace function public.cl_tick(p_slot text) returns void language plpgsql security definer set search_path = public as $$
declare t date := cl_today(); nd date := cl_next_date(); k text; ids uuid[]; a record; ins int;
begin
  if nd is not null and nd - t <= 1 then perform cl_draw(nd); end if;           -- the draw (6:00 PM the evening before, or at once if later)
  -- group mail to harigroup@iisc.ac.in: who cleans what
  if nd is not null and exists (select 1 from cl_assignments where clean_date = nd) then
    if (p_slot = 'evening' and nd = t + 1) or (p_slot = 'morning' and nd = t) then
      k := 'group:' || p_slot || ':' || nd;
      insert into cl_mail_log (key) values (k) on conflict do nothing; get diagnostics ins = row_count;
      if ins = 1 then perform cl_post(jsonb_build_object('kind','group','stage',p_slot,'date',nd)); end if;
    end if;
  end if;
  -- personal reminders: only the people who have not signed off (after 12:00 noon of the cleaning day)
  ids := '{}';
  for a in select id from cl_assignments where done_at is null
           and (clean_date < t or (clean_date = t and p_slot = 'evening')) loop
    k := 'overdue:' || a.id || ':' || t || ':' || p_slot;
    insert into cl_mail_log (key) values (k) on conflict do nothing; get diagnostics ins = row_count;
    if ins = 1 then ids := ids || a.id; end if;
  end loop;
  if cardinality(ids) > 0 then perform cl_post(jsonb_build_object('kind','overdue','ids',to_jsonb(ids))); end if;
  delete from cl_mail_log where sent_at < now() - interval '120 days';
end $$;

-- nobody logged in may run the internal functions
revoke execute on function public.cl_draw(date), public.cl_tick(text), public.cl_post(jsonb), public.cl_reassign_upcoming(), public.cl_member_guard(), public.cl_settings_changed(), public.cl_holiday_added() from public, anon, authenticated;
revoke execute on function public.cl_is_member(), public.cl_is_admin(), public.cl_next_date(), public.cl_mark_done(uuid), public.cl_undo_done(uuid), public.cl_sync(), public.cl_today() from public, anon;
grant execute on function public.cl_is_member(), public.cl_is_admin(), public.cl_next_date(), public.cl_mark_done(uuid), public.cl_undo_done(uuid), public.cl_sync(), public.cl_today() to authenticated;

-- 10) Schedules (pg_cron runs in UTC): 18:00 IST = 12:30 UTC, 08:45 IST = 03:15 UTC -----------------
create extension if not exists pg_cron;
select cron.unschedule(jobid) from cron.job where jobname in ('cl-evening','cl-morning');
select cron.schedule('cl-evening', '30 12 * * *', $$select public.cl_tick('evening')$$);
select cron.schedule('cl-morning', '15 3 * * *',  $$select public.cl_tick('morning')$$);

-- 11) Allow listed cleaning members to have a login (same single login as booking / invoice) -------------
create or replace function public.portal_block_unlisted_signup() returns trigger
language plpgsql security definer set search_path = public as $$
declare ok boolean := false;
begin
  select exists (select 1 from public.staff where lower(email) = lower(new.email) and active) into ok;
  if not ok and to_regclass('public.booking_members') is not null then
    execute 'select exists (select 1 from public.booking_members where email = lower($1) and status = ''active'')' into ok using new.email;
  end if;
  if not ok then
    select exists (select 1 from public.cl_members where email = lower(new.email) and status = 'active') into ok;
  end if;
  if not ok then raise exception 'This email is not approved for this portal.'; end if;
  return new;
end $$;
revoke execute on function public.portal_block_unlisted_signup() from public, anon, authenticated;

-- 12) First admin(s) and the two labs' places: run these lines by hand after checking the emails -----------
-- insert into public.cl_private (k, v) values ('webhook_secret', 'SAME_TEXT_AS_WEBHOOK_SECRET') on conflict (k) do update set v = excluded.v;
-- insert into public.cl_members (email, name, lab, role) values ('YOUR_EMAIL@iisc.ac.in', 'Your Name', 'E222', 'admin') on conflict do nothing;
