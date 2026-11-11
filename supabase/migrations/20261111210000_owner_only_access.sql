-- Owner-only access.
--
-- Before: anyone with the app's publishable key could read and change stock.
-- After:  only signed-in users listed in private.app_users can. Anyone else who
--         manages to sign up sees nothing and can't call the functions.
--
-- private.app_users lives outside the public schema, so it is not reachable
-- through the API. Add yourself after creating your account:
--   insert into private.app_users (user_id)
--   select id from auth.users where email = 'you@example.com';

create schema if not exists private;

create table private.app_users (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);

alter table private.app_users enable row level security;

create function private.is_app_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.app_users u where u.user_id = (select auth.uid())
  );
$$;

revoke all on function private.is_app_user() from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.is_app_user() to authenticated;

-- ---------------------------------------------------------------------------
-- Tables and view: no anonymous access; signed-in app users can read.
-- ---------------------------------------------------------------------------

drop policy "v1: anyone with the app key can read spools"       on public.spools;
drop policy "v1: anyone with the app key can read reservations" on public.reservations;

revoke all on public.spools       from anon;
revoke all on public.reservations from anon;
revoke all on public.spool_stock  from anon;

create policy "App users can read spools"
  on public.spools for select to authenticated
  using ((select private.is_app_user()));

create policy "App users can read reservations"
  on public.reservations for select to authenticated
  using ((select private.is_app_user()));

-- ---------------------------------------------------------------------------
-- Functions: same logic as before, plus an access check first.
-- ---------------------------------------------------------------------------

create or replace function public.reserve_filament(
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
  if not private.is_app_user() then
    raise exception 'This account does not have access to JennuCrafts Inventory.'
      using errcode = '42501', hint = 'not_allowed';
  end if;

  if p_grams is null or p_grams <= 0 then
    raise exception 'Grams to reserve must be greater than 0.'
      using errcode = '22023', hint = 'invalid_grams';
  end if;

  if p_job_name is null or length(trim(p_job_name)) = 0 then
    raise exception 'Give the print job a name.'
      using errcode = '22023', hint = 'invalid_job_name';
  end if;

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

create or replace function public.add_spool_stock(
  p_brand text,
  p_color text,
  p_grams numeric
)
returns table (
  id              uuid,
  brand           text,
  color           text,
  remaining_grams numeric,
  merged          boolean
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not private.is_app_user() then
    raise exception 'This account does not have access to JennuCrafts Inventory.'
      using errcode = '42501', hint = 'not_allowed';
  end if;

  if p_grams is null or p_grams <= 0 then
    raise exception 'Grams to add must be greater than 0.'
      using errcode = '22023', hint = 'invalid_grams';
  end if;

  if p_brand is null or length(trim(p_brand)) = 0
     or p_color is null or length(trim(p_color)) = 0 then
    raise exception 'Brand and color are required.'
      using errcode = '22023', hint = 'invalid_spool';
  end if;

  return query
  insert into public.spools as s (brand, color, remaining_grams)
  values (trim(p_brand), trim(p_color), p_grams)
  on conflict (lower(trim(brand)), lower(trim(color)))
  do update set remaining_grams = s.remaining_grams + excluded.remaining_grams
  returning s.id, s.brand, s.color, s.remaining_grams, (s.xmax <> 0) as merged;
end;
$$;

create or replace function public.update_spool(
  p_spool_id        uuid,
  p_brand           text,
  p_color           text,
  p_remaining_grams numeric
)
returns public.spools
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.spools;
begin
  if not private.is_app_user() then
    raise exception 'This account does not have access to JennuCrafts Inventory.'
      using errcode = '42501', hint = 'not_allowed';
  end if;

  if p_brand is null or length(trim(p_brand)) = 0
     or p_color is null or length(trim(p_color)) = 0 then
    raise exception 'Brand and color are required.'
      using errcode = '22023', hint = 'invalid_spool';
  end if;

  if p_remaining_grams is null or p_remaining_grams < 0 then
    raise exception 'Remaining grams must be 0 or more.'
      using errcode = '22023', hint = 'invalid_grams';
  end if;

  perform 1 from public.spools s where s.id = p_spool_id for update;
  if not found then
    raise exception 'Spool not found.'
      using errcode = 'P0002', hint = 'spool_not_found';
  end if;

  begin
    update public.spools s
       set brand           = trim(p_brand),
           color           = trim(p_color),
           remaining_grams = p_remaining_grams
     where s.id = p_spool_id
    returning * into v_row;
  exception when unique_violation then
    raise exception 'There is already a % % row. Add the grams there instead.', trim(p_brand), trim(p_color)
      using errcode = '23505', hint = 'duplicate_spool';
  end;

  return v_row;
end;
$$;

revoke execute on function public.reserve_filament(uuid, numeric, text)       from anon;
revoke execute on function public.add_spool_stock(text, text, numeric)        from anon;
revoke execute on function public.update_spool(uuid, text, text, numeric)     from anon;

-- Lets the app tell "signed in but not on the list" apart from "no spools yet".
create function public.current_user_has_access()
returns boolean
language sql
stable
set search_path = ''
as $$
  select private.is_app_user();
$$;

revoke all on function public.current_user_has_access() from public, anon;
grant execute on function public.current_user_has_access() to authenticated;
