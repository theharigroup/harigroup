-- Security patch 2026-12 (found in the December security review). Run ONCE in the Supabase SQL editor; safe to run again.
-- Run it AFTER invoice-workflow-guard.sql and invoice-data-rules.sql. It replaces public.inv_guard() and public.inv_no_dup().
--
-- What it fixes
--   1. Invoice ids may only contain letters, digits, "_" and "-" (the page no longer puts ids into script, this is the backstop).
--   2. The comment history is append-only: nobody (except the Administrator / SQL editor) can edit or delete an old comment,
--      and every NEW comment must be signed with the caller's own name from the staff list.
--   3. created_by / created_at never change, and the approval stamps (accountant_received_*, office_received_*, completed_*,
--      po_number) can only be written by the step that owns them, signed with the caller's own name.
--   4. The "same vendor + invoice number" rule is also applied when vendor / invoice number is changed on an existing invoice.
--
-- BEFORE you run it, check that no existing invoice id would be refused by rule 1 (this should return no rows):
--   select id from public.invoices where id::text !~ '^[A-Za-z0-9_-]{1,64}$';
-- (the constraint is added NOT VALID, so old rows are never re-checked, but a row like that could not be edited later).

-- 1) Invoice id format -----------------------------------------------------------------
alter table public.invoices drop constraint if exists inv_id_safe;
alter table public.invoices add constraint inv_id_safe check (id::text ~ '^[A-Za-z0-9_-]{1,64}$') not valid;

-- 2) + 3) Workflow guard with audit-trail protection ---------------------------------------
create or replace function public.inv_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  r   text := public.staff_role();
  mgr boolean := r in ('Solvent Manager','Chemical Manager','Glassware Manager','Lab Receiver');
  me  text;                       -- the caller's name from the staff list (what the page writes into comments / stamps)
  pst text;
  o jsonb; n jsonb;               -- old / new row as json, so this works whatever the column types are
  oc jsonb; nc jsonb; olen int;
  stamps text[] := array['accountant_received_by','accountant_received_at','office_received_by','office_received_at','completed_by','completed_at','po_number'];
  allowed text[] := '{}';         -- stamp columns this step is allowed to write
  c text;
begin
  if auth.uid() is null or r = 'Administrator' then return coalesce(new, old); end if;
  select name into me from public.staff where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) and active;

  if tg_table_name = 'invoices' then
    n := to_jsonb(new);
    if tg_op = 'INSERT' then
      if new.status <> 'SUBMITTED' then raise exception 'A new invoice must start as SUBMITTED.'; end if;
      if n ->> 'created_by' is distinct from (me || ' (' || r || ')') then raise exception 'An invoice must be recorded under your own name.'; end if;
      foreach c in array stamps || array['rejection_reason'] loop
        if n ->> c is not null then raise exception 'A new invoice cannot carry approval stamps.'; end if;
      end loop;
      nc := coalesce(n -> 'comments', '[]'::jsonb);
      if nc <> '[]'::jsonb and nc <> 'null'::jsonb then raise exception 'A new invoice cannot carry comments.'; end if;
      return new;
    end if;

    -- UPDATE
    o := to_jsonb(old);
    if n -> 'id' is distinct from o -> 'id' then raise exception 'The invoice id cannot be changed.'; end if;
    if n -> 'created_by' is distinct from o -> 'created_by' or n -> 'created_at' is distinct from o -> 'created_at' then
      raise exception 'Who recorded the invoice, and when, cannot be changed.';
    end if;

    -- comments: append-only, each new one signed with the caller's own name
    oc := case when o -> 'comments' is null or o -> 'comments' = 'null'::jsonb then '[]'::jsonb else o -> 'comments' end;
    nc := case when n -> 'comments' is null or n -> 'comments' = 'null'::jsonb then '[]'::jsonb else n -> 'comments' end;
    if nc is distinct from oc then
      olen := jsonb_array_length(oc);
      if jsonb_typeof(nc) <> 'array' or jsonb_array_length(nc) < olen
         or (select coalesce(jsonb_agg(e order by i), '[]'::jsonb) from jsonb_array_elements(nc) with ordinality t(e, i) where i <= olen) is distinct from oc then
        raise exception 'Comments can only be added, never changed or removed.';
      end if;
      if exists (select 1 from jsonb_array_elements(nc) with ordinality t(e, i) where i > olen and (e ->> 'user') is distinct from me) then
        raise exception 'A comment must be posted under your own name.';
      end if;
    end if;

    if (n - 'comments') = (o - 'comments') then return new; end if;   -- comment only: any staff

    -- which approval stamps may this step write?
    if new.status = old.status then
      allowed := '{}';
    elsif old.status = 'SUBMITTED' and new.status = 'ACCOUNTANT_RECEIVED' then allowed := array['accountant_received_by','accountant_received_at'];
    elsif old.status = 'ACCOUNTANT_RECEIVED' and new.status = 'OFFICE_RECEIVED' then allowed := array['office_received_by','office_received_at'];
    elsif old.status = 'OFFICE_RECEIVED' and new.status = 'COMPLETED' then allowed := array['completed_by','completed_at','po_number'];
    end if;
    foreach c in array stamps loop
      if n -> c is distinct from o -> c and not (c = any (allowed)) then
        raise exception 'Your role cannot change % at this step.', c;
      end if;
    end loop;
    if n -> 'accountant_received_by' is distinct from o -> 'accountant_received_by' and n ->> 'accountant_received_by' is distinct from (me || ' (' || r || ')') then raise exception 'The accountant stamp must carry your own name.'; end if;
    if n -> 'office_received_by' is distinct from o -> 'office_received_by' and n ->> 'office_received_by' is distinct from (me || ' (' || r || ')') then raise exception 'The office stamp must carry your own name.'; end if;
    if n -> 'completed_by' is distinct from o -> 'completed_by' and n ->> 'completed_by' is distinct from me then raise exception 'The completion stamp must carry your own name.'; end if;
    if new.status = old.status and n -> 'rejection_reason' is distinct from o -> 'rejection_reason' then raise exception 'The rejection reason cannot be changed on its own.'; end if;

    if new.status = old.status then
      if old.status in ('SUBMITTED','REJECTED') and (mgr or r = 'Lab Accountant') then return new; end if;
      if old.status not in ('SUBMITTED','REJECTED') and r = 'Lab Accountant' then return new; end if;
    elsif r = 'Lab Accountant' and ((old.status = 'SUBMITTED' and new.status in ('ACCOUNTANT_RECEIVED','REJECTED'))
                                 or (old.status = 'ACCOUNTANT_RECEIVED' and new.status = 'OFFICE_RECEIVED')) then
      return new;
    elsif r = 'Office Staff' and old.status = 'OFFICE_RECEIVED' and new.status = 'COMPLETED' then
      return new;
    elsif mgr and old.status = 'REJECTED' and new.status = 'SUBMITTED' then
      return new;
    end if;
    raise exception 'Your role cannot make this change at this step.';
  end if;

  -- invoice_items: managers only while the invoice is still with them; the accountant any time
  select status into pst from public.invoices where id = coalesce(new.invoice_id, old.invoice_id);
  if r = 'Lab Accountant' then return coalesce(new, old); end if;
  if mgr and (pst is null or pst in ('SUBMITTED','REJECTED')) then return coalesce(new, old); end if;
  raise exception 'These invoice lines can no longer be changed by your role.';
end $$;
revoke all on function public.inv_guard() from public, anon, authenticated;

drop trigger if exists inv_guard on public.invoices;
create trigger inv_guard before insert or update on public.invoices for each row execute function public.inv_guard();
drop trigger if exists inv_items_guard on public.invoice_items;
create trigger inv_items_guard before insert or update or delete on public.invoice_items for each row execute function public.inv_guard();

-- 4) Duplicate vendor + invoice number: new invoices AND edits that change vendor / invoice number ----------
create or replace function public.inv_no_dup() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE'
     and lower(trim(new.vendor)) is not distinct from lower(trim(old.vendor))
     and lower(trim(new.invoice_number)) is not distinct from lower(trim(old.invoice_number)) then
    return new;                                   -- nothing that matters changed: never block the edit
  end if;
  if exists (select 1 from public.invoices
             where lower(trim(vendor)) = lower(trim(new.vendor)) and lower(trim(invoice_number)) = lower(trim(new.invoice_number)) and id <> new.id) then
    raise exception 'Invoice % from % is already recorded.', new.invoice_number, new.vendor;
  end if;
  return new;
end $$;
revoke all on function public.inv_no_dup() from public, anon, authenticated;
drop trigger if exists inv_no_dup on public.invoices;
create trigger inv_no_dup before insert or update on public.invoices for each row execute function public.inv_no_dup();
