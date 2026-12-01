-- Hari Group · Lab Cleaning · cancel or reschedule one cleaning day (run once, after cleaning-setup.sql)
-- Cancel     = add the date to cl_holidays (already supported). The weekly rhythm continues the week after.
-- Reschedule = move ONE cleaning day to another date. The week after is unaffected. Nobody picks people:
--              places already drawn for the old date simply move with it; otherwise the system draws as usual.
-- Safe to run more than once.

create table if not exists public.cl_moves (
  from_day date primary key,                       -- the regular cleaning date that was moved away
  to_day   date not null unique,                   -- the date it was moved to
  note     text check (note is null or length(note) <= 80),
  check (from_day <> to_day)
);
alter table public.cl_moves enable row level security;
revoke all on public.cl_moves from anon, authenticated;
grant select on public.cl_moves to authenticated;             -- read only: changes go through the two functions below
drop policy if exists cl_moves_read on public.cl_moves;
create policy cl_moves_read on public.cl_moves for select to authenticated using (public.cl_is_member());

-- next cleaning date: the saved weekday (minus holidays and moved-away dates) plus dates moved to
create or replace function public.cl_next_date() returns date language sql stable security definer set search_path = public as $$
  select min(d) from (
    select public.cl_today() + g as d from generate_series(0, 40) g
      where extract(dow from public.cl_today() + g)::int = (select clean_dow from cl_settings where id = 1)
        and not exists (select 1 from cl_moves m where m.from_day = public.cl_today() + g)
    union
    select to_day from cl_moves where to_day >= public.cl_today()
  ) x
  where not exists (select 1 from cl_holidays h where h.day = x.d) and d >= public.cl_today() $$;

-- weekday change also clears one-off moves (the not-yet-done draw is cleared as before)
create or replace function public.cl_settings_changed() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.clean_dow is distinct from old.clean_dow then
    delete from cl_moves where from_day >= cl_today() or to_day >= cl_today();
    delete from cl_assignments where clean_date >= cl_today() and done_at is null and extract(dow from clean_date)::int <> new.clean_dow;
  end if;
  return new;
end $$;

create or replace function public.cl_reschedule_day(p_from date, p_to date, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare dow int := (select clean_dow from cl_settings where id = 1); mv cl_moves;
begin
  if not cl_is_admin() then raise exception 'Only an admin can reschedule.'; end if;
  if p_from < cl_today() then raise exception 'That cleaning day has already passed.'; end if;
  if p_to < cl_today() or p_to > cl_today() + 90 then raise exception 'Choose a new date within the next 90 days.'; end if;
  if p_to = p_from then raise exception 'Choose a different date.'; end if;
  if exists (select 1 from cl_assignments where clean_date = p_from and done_at is not null) then
    raise exception 'Some places on that day are already signed off.'; end if;
  select * into mv from cl_moves where to_day = p_from;                       -- moving a day that was itself moved
  if mv.from_day is null then
    if extract(dow from p_from)::int <> dow or exists (select 1 from cl_holidays where day = p_from)
       or exists (select 1 from cl_moves where from_day = p_from) then
      raise exception 'That date is not a scheduled cleaning day.'; end if;
  end if;
  if exists (select 1 from cl_holidays where day = p_to) then raise exception 'That date is a holiday.'; end if;
  if exists (select 1 from cl_assignments where clean_date = p_to) then raise exception 'That date already has a cleaning.'; end if;
  if (extract(dow from p_to)::int = dow and not exists (select 1 from cl_moves where from_day = p_to))
     or exists (select 1 from cl_moves where to_day = p_to) then raise exception 'That date is already a cleaning day.'; end if;
  if mv.from_day is not null then
    if mv.from_day = p_to then delete from cl_moves where to_day = p_from;      -- moved back to its original date
    else update cl_moves set to_day = p_to, note = nullif(trim(p_note), '') where to_day = p_from; end if;
  else
    insert into cl_moves (from_day, to_day, note) values (p_from, p_to, nullif(trim(p_note), ''));
  end if;
  update cl_assignments set clean_date = p_to where clean_date = p_from and done_at is null;
end $$;

-- put a moved cleaning back on its original date (if that date is still ahead; otherwise it is drawn again)
create or replace function public.cl_unmove_day(p_to date) returns void
language plpgsql security definer set search_path = public as $$
declare mv cl_moves;
begin
  if not cl_is_admin() then raise exception 'Only an admin can change the schedule.'; end if;
  select * into mv from cl_moves where to_day = p_to;
  if not found then return; end if;
  if exists (select 1 from cl_assignments where clean_date = p_to and done_at is not null) then
    raise exception 'Some places on that day are already signed off.'; end if;
  delete from cl_moves where to_day = p_to;
  if mv.from_day >= cl_today() and not exists (select 1 from cl_holidays where day = mv.from_day)
     and not exists (select 1 from cl_assignments where clean_date = mv.from_day) then
    update cl_assignments set clean_date = mv.from_day where clean_date = p_to and done_at is null;
  else
    delete from cl_assignments where clean_date = p_to and done_at is null;
  end if;
end $$;

revoke execute on function public.cl_reschedule_day(date, date, text), public.cl_unmove_day(date) from public, anon;
grant execute on function public.cl_reschedule_day(date, date, text), public.cl_unmove_day(date) to authenticated;
