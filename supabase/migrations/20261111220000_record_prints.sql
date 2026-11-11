-- Record what a print actually used, or cancel a reservation.
--
--   record_print(reservation, actual_grams, 'printed')
--     -> logs the usage, deducts the grams from the spool, closes the reservation.
--   record_print(reservation, actual_grams, 'failed')
--     -> logs the usage and deducts the grams, but keeps the reservation open
--        so the job can be printed again.
--   cancel_reservation(reservation)
--     -> releases the reserved grams; nothing is deducted.
--
-- Each runs in one transaction and locks the spool row first (the same lock
-- reserve_filament takes), so these can't interleave with a new reservation.

create table public.print_logs (
  id             uuid primary key default gen_random_uuid(),
  reservation_id uuid not null references public.reservations (id) on delete restrict,
  spool_id       uuid not null references public.spools (id) on delete restrict,
  job_name       text not null,
  outcome        text not null check (outcome in ('printed', 'failed')),
  grams_used     numeric(10, 2) not null check (grams_used >= 0),
  created_at     timestamptz not null default now()
);

comment on table public.print_logs is 'Actual filament used per print attempt, including failed prints.';

create index print_logs_recent on public.print_logs (created_at desc);

alter table public.reservations
  add column closed_at timestamptz;

alter table public.print_logs enable row level security;

grant select on public.print_logs to authenticated;

create policy "App users can read print logs"
  on public.print_logs for select to authenticated
  using ((select private.is_app_user()));

-- ---------------------------------------------------------------------------

create function public.record_print(
  p_reservation_id uuid,
  p_grams_used     numeric,
  p_outcome        text
)
returns public.print_logs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_res        public.reservations;
  v_remaining  numeric(10, 2);
  v_other_res  numeric(10, 2);
  v_log        public.print_logs;
begin
  if not private.is_app_user() then
    raise exception 'This account does not have access to JennuCrafts Inventory.'
      using errcode = '42501', hint = 'not_allowed';
  end if;

  if p_outcome is null or p_outcome not in ('printed', 'failed') then
    raise exception 'Outcome must be printed or failed.'
      using errcode = '22023', hint = 'invalid_outcome';
  end if;

  if p_grams_used is null or p_grams_used < 0 then
    raise exception 'Grams used must be 0 or more.'
      using errcode = '22023', hint = 'invalid_grams';
  end if;

  select * into v_res from public.reservations r where r.id = p_reservation_id;
  if not found then
    raise exception 'Reservation not found.'
      using errcode = 'P0002', hint = 'reservation_not_found';
  end if;

  -- Lock the spool, then re-read the reservation under the lock.
  select s.remaining_grams into v_remaining
    from public.spools s where s.id = v_res.spool_id for update;

  select * into v_res from public.reservations r where r.id = p_reservation_id for update;
  if v_res.status <> 'reserved' then
    raise exception 'This reservation is already closed.'
      using errcode = 'P0001', hint = 'reservation_closed';
  end if;

  if p_grams_used > v_remaining then
    raise exception 'The spool only has % g left, so % g can''t have been used. Check the number, or correct the spool''s remaining grams first.',
        v_remaining, p_grams_used
      using errcode = 'P0001', hint = 'more_than_remaining';
  end if;

  -- Grams reserved by everything that stays open after this call.
  select coalesce(sum(r.grams), 0) into v_other_res
    from public.reservations r
   where r.spool_id = v_res.spool_id
     and r.status = 'reserved'
     and (p_outcome = 'failed' or r.id <> v_res.id);

  if v_remaining - p_grams_used < v_other_res then
    raise exception 'Recording % g would leave % g on the spool, but % g is still reserved. Lower or cancel a reservation, or correct the spool''s remaining grams first.',
        p_grams_used, v_remaining - p_grams_used, v_other_res
      using errcode = 'P0001', hint = 'below_reserved';
  end if;

  if p_outcome = 'printed' then
    update public.reservations r
       set status = 'consumed', closed_at = now()
     where r.id = v_res.id;
  end if;

  update public.spools s
     set remaining_grams = s.remaining_grams - p_grams_used
   where s.id = v_res.spool_id;

  insert into public.print_logs (reservation_id, spool_id, job_name, outcome, grams_used)
  values (v_res.id, v_res.spool_id, v_res.job_name, p_outcome, p_grams_used)
  returning * into v_log;

  return v_log;
end;
$$;

comment on function public.record_print(uuid, numeric, text) is
  'Logs actual grams used for a reservation and deducts them from the spool; printed closes the reservation, failed keeps it open.';

create function public.cancel_reservation(p_reservation_id uuid)
returns public.reservations
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_res public.reservations;
begin
  if not private.is_app_user() then
    raise exception 'This account does not have access to JennuCrafts Inventory.'
      using errcode = '42501', hint = 'not_allowed';
  end if;

  select * into v_res from public.reservations r where r.id = p_reservation_id;
  if not found then
    raise exception 'Reservation not found.'
      using errcode = 'P0002', hint = 'reservation_not_found';
  end if;

  perform 1 from public.spools s where s.id = v_res.spool_id for update;

  update public.reservations r
     set status = 'released', closed_at = now()
   where r.id = p_reservation_id
     and r.status = 'reserved'
  returning * into v_res;

  if not found then
    raise exception 'This reservation is already closed.'
      using errcode = 'P0001', hint = 'reservation_closed';
  end if;

  return v_res;
end;
$$;

comment on function public.cancel_reservation(uuid) is
  'Releases a reservation without deducting any filament.';

revoke all on function public.record_print(uuid, numeric, text) from public, anon;
revoke all on function public.cancel_reservation(uuid)          from public, anon;
grant execute on function public.record_print(uuid, numeric, text) to authenticated;
grant execute on function public.cancel_reservation(uuid)          to authenticated;
