-- Models made of several filaments, and their cost of goods (COGS).
--
-- A model has one or more parts: grams per print plus a default filament
-- (spool row). products.grams_per_unit is kept equal to the sum of its parts.
--
-- COGS per print = Σ part grams × default spool's paid price per kg / 1000.
-- (model_costs view; "regular" is the same at list price.)
--
-- Reserving a model reserves every part on its spool in one transaction
-- (reserve_model). You can swap a part's spool per order; the cost follows the
-- spool actually used and is stored on each reservation (cost_paid).

create table public.model_parts (
  id               uuid primary key default gen_random_uuid(),
  product_id       uuid not null references public.products (id) on delete cascade,
  label            text not null default 'Main' check (length(trim(label)) between 1 and 60),
  grams            numeric(10, 2) not null check (grams > 0),
  default_spool_id uuid references public.spools (id) on delete set null,
  position         integer not null default 0,
  created_at       timestamptz not null default now()
);

comment on table public.model_parts is 'Filament parts of a model: grams per print and the default filament for each.';

create index model_parts_by_product on public.model_parts (product_id, position, created_at);

alter table public.model_parts enable row level security;
grant select, insert, update, delete on public.model_parts to authenticated;

create policy "App users can read model parts"   on public.model_parts for select to authenticated using ((select private.is_app_user()));
create policy "App users can add model parts"    on public.model_parts for insert to authenticated with check ((select private.is_app_user()));
create policy "App users can edit model parts"   on public.model_parts for update to authenticated using ((select private.is_app_user())) with check ((select private.is_app_user()));
create policy "App users can delete model parts" on public.model_parts for delete to authenticated using ((select private.is_app_user()));

-- Existing models become one-part models with no default filament yet.
insert into public.model_parts (product_id, label, grams)
select id, 'Main', grams_per_unit from public.products;

-- Keep products.grams_per_unit = sum of parts; a model must keep at least one part.
create function private.sync_model_grams()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product uuid := coalesce(new.product_id, old.product_id);
  v_total   numeric(10, 2);
begin
  select sum(grams) into v_total from public.model_parts where product_id = v_product;

  if v_total is null then
    -- Last part removed: allowed only when the model itself is being deleted.
    if exists (select 1 from public.products where id = v_product) then
      raise exception 'A model needs at least one filament part.'
        using errcode = 'P0001', hint = 'last_part';
    end if;
    return null;
  end if;

  update public.products set grams_per_unit = v_total where id = v_product and grams_per_unit <> v_total;

  if tg_op = 'UPDATE' and old.product_id <> new.product_id then
    update public.products p
       set grams_per_unit = (select sum(grams) from public.model_parts where product_id = old.product_id)
     where p.id = old.product_id;
  end if;
  return null;
end;
$$;

create trigger model_parts_sync_grams
after insert or update or delete on public.model_parts
for each row execute function private.sync_model_grams();

-- Reservations remember which model part they were for, which reservations
-- belong together (one order of a multi-part model), and the cost at the time.
alter table public.reservations
  add column part_id   uuid references public.model_parts (id) on delete set null,
  add column group_id  uuid,
  add column cost_paid numeric(10, 2);

create index reservations_by_group on public.reservations (group_id) where group_id is not null;

-- ---------------------------------------------------------------------------
-- COGS per model (default filaments)
-- ---------------------------------------------------------------------------

create view public.model_costs
with (security_invoker = true) as
select
  p.id                                                         as product_id,
  sum(mp.grams)                                                as grams_per_unit,
  count(*)                                                     as parts,
  count(*) filter (where s.paid_price_per_kg is null)          as parts_without_price,
  round(sum(mp.grams * s.paid_price_per_kg) / 1000, 2)         as cost_paid,
  round(sum(mp.grams * s.regular_price_per_kg) / 1000, 2)      as cost_regular,
  count(*) filter (where s.regular_price_per_kg is null)       as parts_without_regular
from public.products p
join public.model_parts mp on mp.product_id = p.id
left join public.spools s on s.id = mp.default_spool_id
group by p.id;

grant select on public.model_costs to authenticated;

-- ---------------------------------------------------------------------------
-- propose_model: read-only plan for quantity × model, one spool per part.
-- p_spools maps part id -> spool id; parts not in it use their default spool.
-- Availability is checked per spool, so two parts on the same spool add up.
-- ---------------------------------------------------------------------------

create function public.propose_model(
  p_product_id uuid,
  p_quantity   integer,
  p_spools     jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_product public.products;
  v_parts   jsonb := '[]'::jsonb;
  v_spools  jsonb;
  r         record;
begin
  if not private.is_app_user() then
    raise exception 'This account does not have access to JennuCrafts Inventory.'
      using errcode = '42501', hint = 'not_allowed';
  end if;

  if p_quantity is null or p_quantity < 1 then
    raise exception 'Quantity must be at least 1.' using errcode = '22023', hint = 'invalid_quantity';
  end if;

  select * into v_product from public.products p where p.id = p_product_id;
  if not found then
    raise exception 'Model not found.' using errcode = 'P0002', hint = 'product_not_found';
  end if;

  for r in
    select mp.id as part_id, mp.label, mp.grams,
           coalesce((p_spools ->> mp.id::text)::uuid, mp.default_spool_id) as spool_id
      from public.model_parts mp
     where mp.product_id = p_product_id
     order by mp.position, mp.created_at
  loop
    if r.spool_id is null then
      raise exception 'Choose a filament for the "%" part of %.', r.label, v_product.name
        using errcode = '22023', hint = 'part_without_spool';
    end if;
    v_parts := v_parts || jsonb_build_object(
      'part_id', r.part_id, 'label', r.label, 'grams_per_unit', r.grams,
      'grams_needed', r.grams * p_quantity, 'spool_id', r.spool_id);
  end loop;

  -- Per-spool totals (parts sharing a spool add up), then decorate each part.
  with parts as (
    select (e.val ->> 'part_id')::uuid        as part_id,
           e.val ->> 'label'                  as label,
           (e.val ->> 'grams_per_unit')::numeric as grams_per_unit,
           (e.val ->> 'grams_needed')::numeric   as grams_needed,
           (e.val ->> 'spool_id')::uuid       as spool_id,
           (e.val ->> 'grams_needed')::numeric   as need,
           e.n
      from jsonb_array_elements(v_parts) with ordinality as e(val, n)
  ),
  per_spool as (
    select spool_id, sum(need) as need from parts group by spool_id
  )
  select jsonb_agg(
           jsonb_build_object(
             'part_id', pa.part_id, 'label', pa.label,
             'grams_per_unit', pa.grams_per_unit, 'grams_needed', pa.grams_needed,
             'spool_id', st.id, 'brand', st.brand, 'color', st.color,
             'remaining_grams', st.remaining_grams, 'reserved_grams', st.reserved_grams,
             'available_grams', st.available_grams,
             'spool_needed', ps.need,
             'available_after', st.available_grams - ps.need,
             'fits', ps.need <= st.available_grams,
             'missing_grams', greatest(ps.need - st.available_grams, 0),
             'paid_price_per_kg', st.paid_price_per_kg,
             'cost_paid', round(pa.grams_needed * st.paid_price_per_kg / 1000, 2)
           ) order by pa.n
         )
    into v_spools
    from parts pa
    join per_spool ps on ps.spool_id = pa.spool_id
    left join public.spool_stock st on st.id = pa.spool_id;

  if exists (select 1 from jsonb_array_elements(v_spools) e where e ->> 'brand' is null) then
    raise exception 'Spool not found.' using errcode = 'P0002', hint = 'spool_not_found';
  end if;

  return jsonb_build_object(
    'model_id',       v_product.id,
    'model_name',     v_product.name,
    'quantity',       p_quantity,
    'grams_per_unit', v_product.grams_per_unit,
    'grams_needed',   v_product.grams_per_unit * p_quantity,
    'parts',          v_spools,
    'fits',           not exists (select 1 from jsonb_array_elements(v_spools) e where (e ->> 'fits')::boolean = false),
    'cost_paid',      case when exists (select 1 from jsonb_array_elements(v_spools) e where e ->> 'paid_price_per_kg' is null)
                           then null
                           else (select sum((e ->> 'cost_paid')::numeric) from jsonb_array_elements(v_spools) e) end,
    'parts_without_price', (select count(*) from jsonb_array_elements(v_spools) e where e ->> 'paid_price_per_kg' is null)
  );
end;
$$;

comment on function public.propose_model(uuid, integer, jsonb) is
  'Read-only: per-part grams, availability and cost for quantity × model, using default or chosen spools. Reserves nothing.';

-- ---------------------------------------------------------------------------
-- reserve_model: reserve every part in one transaction.
-- Spools are locked in id order so two concurrent orders can't deadlock.
-- ---------------------------------------------------------------------------

create function public.reserve_model(
  p_product_id uuid,
  p_quantity   integer,
  p_spools     jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan  jsonb;
  v_group uuid := gen_random_uuid();
  v_name  text;
  v_multi boolean;
  v_part  jsonb;
  v_res   public.reservations;
  v_ids   uuid[] := '{}';
begin
  -- Validates access, quantity, model and spools; also gives per-part grams.
  v_plan := public.propose_model(p_product_id, p_quantity, p_spools);
  v_name := v_plan ->> 'model_name';
  v_multi := jsonb_array_length(v_plan -> 'parts') > 1;

  -- Take every spool lock up front, in a fixed order.
  perform 1 from public.spools s
   where s.id in (select (e ->> 'spool_id')::uuid from jsonb_array_elements(v_plan -> 'parts') e)
   order by s.id
   for update;

  for v_part in select e from jsonb_array_elements(v_plan -> 'parts') e order by (e ->> 'spool_id')
  loop
    -- Same stock check as every other reservation (re-sums under the lock).
    v_res := public.reserve_filament(
      (v_part ->> 'spool_id')::uuid,
      (v_part ->> 'grams_needed')::numeric,
      case when v_multi then format('%s× %s (%s)', p_quantity, v_name, v_part ->> 'label')
           else format('%s× %s', p_quantity, v_name) end
    );

    update public.reservations r
       set product_id = p_product_id,
           quantity   = p_quantity,
           part_id    = (v_part ->> 'part_id')::uuid,
           group_id   = v_group,
           cost_paid  = round((v_part ->> 'grams_needed')::numeric
                              * (select s.paid_price_per_kg from public.spools s where s.id = r.spool_id) / 1000, 2)
     where r.id = v_res.id;

    v_ids := v_ids || v_res.id;
  end loop;

  return jsonb_build_object(
    'group_id',        v_group,
    'reservation_ids', to_jsonb(v_ids),
    'job_name',        format('%s× %s', p_quantity, v_name),
    'grams',           (v_plan ->> 'grams_needed')::numeric,
    'cost_paid',       (select sum(cost_paid) from public.reservations where group_id = v_group)
  );
end;
$$;

comment on function public.reserve_model(uuid, integer, jsonb) is
  'Reserves quantity × every part of a model on its spool in one transaction (default or chosen spools), with a cost snapshot.';

revoke all on function public.propose_model(uuid, integer, jsonb) from public, anon;
revoke all on function public.reserve_model(uuid, integer, jsonb) from public, anon;
grant execute on function public.propose_model(uuid, integer, jsonb) to authenticated;
grant execute on function public.reserve_model(uuid, integer, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Model creation in one step: the model plus its first part.
-- ---------------------------------------------------------------------------

create function public.create_model(
  p_name             text,
  p_grams            numeric,
  p_default_spool_id uuid default null,
  p_label            text default 'Main'
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not private.is_app_user() then
    raise exception 'This account does not have access to JennuCrafts Inventory.'
      using errcode = '42501', hint = 'not_allowed';
  end if;
  if p_grams is null or p_grams <= 0 then
    raise exception 'Grams per print must be greater than 0.' using errcode = '22023', hint = 'invalid_grams';
  end if;

  insert into public.products (name, grams_per_unit) values (trim(p_name), p_grams) returning id into v_id;
  insert into public.model_parts (product_id, label, grams, default_spool_id)
  values (v_id, coalesce(nullif(trim(p_label), ''), 'Main'), p_grams, p_default_spool_id);
  return v_id;
end;
$$;

revoke all on function public.create_model(text, numeric, uuid, text) from public, anon;
grant execute on function public.create_model(text, numeric, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Older entry points now go through the part-aware functions.
-- reserve_product / propose_reservation: every part on the one given spool
-- (what the single-spool Reserve form and the first assistant version did).
-- ---------------------------------------------------------------------------

create or replace function public.reserve_product(
  p_product_id uuid,
  p_quantity   integer,
  p_spool_id   uuid
)
returns public.reservations
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_map  jsonb;
  v_out  jsonb;
  v_row  public.reservations;
begin
  select coalesce(jsonb_object_agg(mp.id, p_spool_id), '{}'::jsonb) into v_map
    from public.model_parts mp where mp.product_id = p_product_id;

  v_out := public.reserve_model(p_product_id, p_quantity, v_map);

  select * into v_row from public.reservations r
   where r.id = (v_out -> 'reservation_ids' ->> 0)::uuid;
  return v_row;
end;
$$;
