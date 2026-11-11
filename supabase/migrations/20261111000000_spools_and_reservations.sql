-- JennuCrafts Inventory v1: PLA spools and filament reservations.
--
-- Rules enforced by the database (not the browser):
--   * remaining_grams is what is physically on the spool.
--   * reserved_grams  is the sum of active reservations for print jobs.
--   * available_grams = remaining_grams - reserved_grams, and can never go below 0.
--   * Reservations can only be created through reserve_filament(), which checks
--     stock and inserts the reservation in one transaction while holding a row
--     lock on the spool, so two concurrent requests can't overbook it.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.spools (
  id              uuid primary key default gen_random_uuid(),
  brand           text not null check (length(trim(brand)) between 1 and 80),
  color           text not null check (length(trim(color)) between 1 and 80),
  remaining_grams numeric(10, 2) not null check (remaining_grams >= 0),
  created_at      timestamptz not null default now()
);

comment on table public.spools is 'One physical PLA spool and the grams left on it.';

create table public.reservations (
  id         uuid primary key default gen_random_uuid(),
  spool_id   uuid not null references public.spools (id) on delete restrict,
  job_name   text not null check (length(trim(job_name)) between 1 and 120),
  grams      numeric(10, 2) not null check (grams > 0),
  status     text not null default 'reserved'
             check (status in ('reserved', 'consumed', 'released')),
  created_at timestamptz not null default now()
);

comment on table public.reservations is
  'Grams set aside on a spool for a print job. Only status = reserved counts against availability.';

create index reservations_active_by_spool
  on public.reservations (spool_id)
  where status = 'reserved';

-- ---------------------------------------------------------------------------
-- Stock view: remaining, reserved, available per spool
-- ---------------------------------------------------------------------------

create view public.spool_stock
with (security_invoker = true) as
select
  s.id,
  s.brand,
  s.color,
  s.remaining_grams,
  coalesce(r.reserved_grams, 0)::numeric(10, 2)                     as reserved_grams,
  (s.remaining_grams - coalesce(r.reserved_grams, 0))::numeric(10, 2) as available_grams,
  s.created_at
from public.spools s
left join (
  select spool_id, sum(grams) as reserved_grams
  from public.reservations
  where status = 'reserved'
  group by spool_id
) r on r.spool_id = s.id;

-- ---------------------------------------------------------------------------
-- reserve_filament: stock check + reservation in a single transaction
-- ---------------------------------------------------------------------------
-- A Postgres function call runs inside one transaction. SELECT ... FOR UPDATE
-- locks the spool row, so a second concurrent call for the same spool waits
-- until the first commits, then sees its reservation when it re-sums. Different
-- spools don't block each other.

create function public.reserve_filament(
  p_spool_id uuid,
  p_grams    numeric,
  p_job_name text
)
returns public.reservations
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_remaining numeric(10, 2);
  v_reserved  numeric(10, 2);
  v_available numeric(10, 2);
  v_row       public.reservations;
begin
  if p_grams is null or p_grams <= 0 then
    raise exception 'Grams to reserve must be greater than 0.'
      using errcode = '22023', hint = 'invalid_grams';
  end if;

  if p_job_name is null or length(trim(p_job_name)) = 0 then
    raise exception 'Give the print job a name.'
      using errcode = '22023', hint = 'invalid_job_name';
  end if;

  -- Lock this spool for the rest of the transaction.
  select s.remaining_grams
    into v_remaining
    from public.spools s
   where s.id = p_spool_id
     for update;

  if not found then
    raise exception 'Spool not found.'
      using errcode = 'P0002', hint = 'spool_not_found';
  end if;

  select coalesce(sum(r.grams), 0)
    into v_reserved
    from public.reservations r
   where r.spool_id = p_spool_id
     and r.status = 'reserved';

  v_available := v_remaining - v_reserved;

  if p_grams > v_available then
    raise exception 'Not enough filament: % g available, % g requested, short by % g.',
        v_available, p_grams, p_grams - v_available
      using errcode = 'P0001',
            hint    = 'insufficient_filament',
            detail  = json_build_object(
                        'available_grams', v_available,
                        'requested_grams', p_grams,
                        'missing_grams',   p_grams - v_available
                      )::text;
  end if;

  insert into public.reservations (spool_id, job_name, grams)
  values (p_spool_id, trim(p_job_name), p_grams)
  returning * into v_row;

  return v_row;
end;
$$;

comment on function public.reserve_filament(uuid, numeric, text) is
  'Atomically checks available grams on a spool and reserves them for a print job.';

-- Lowering remaining_grams below what is already reserved would silently
-- overbook the spool, so block it. The UPDATE already holds the spool's row
-- lock, the same lock reserve_filament takes, so the two can't race.
create function public.guard_spool_remaining()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_reserved numeric(10, 2);
begin
  select coalesce(sum(r.grams), 0)
    into v_reserved
    from public.reservations r
   where r.spool_id = new.id
     and r.status = 'reserved';

  if new.remaining_grams < v_reserved then
    raise exception 'Spool has % g reserved; remaining grams cannot drop below that.', v_reserved
      using errcode = 'P0001', hint = 'below_reserved';
  end if;

  return new;
end;
$$;

create trigger spools_guard_remaining
before update of remaining_grams on public.spools
for each row execute function public.guard_spool_remaining();

-- ---------------------------------------------------------------------------
-- Access (v1: single user, no login yet)
-- ---------------------------------------------------------------------------
-- The browser uses the publishable (anon) key. It may read stock and add
-- spools, but it can only create reservations through reserve_filament().
-- When login is added, swap the "anon" policies for "authenticated" ones
-- scoped to the owner.

alter table public.spools       enable row level security;
alter table public.reservations enable row level security;

grant select, insert on public.spools to anon, authenticated;
grant select on public.reservations   to anon, authenticated;
grant select on public.spool_stock    to anon, authenticated;

create policy "v1: anyone with the app key can read spools"
  on public.spools for select to anon, authenticated using (true);

create policy "v1: anyone with the app key can add spools"
  on public.spools for insert to anon, authenticated with check (true);

create policy "v1: anyone with the app key can read reservations"
  on public.reservations for select to anon, authenticated using (true);

-- No insert/update/delete policy on reservations: direct writes are denied.

revoke all on function public.reserve_filament(uuid, numeric, text) from public;
grant execute on function public.reserve_filament(uuid, numeric, text) to anon, authenticated;

revoke all on function public.guard_spool_remaining() from public, anon, authenticated;
