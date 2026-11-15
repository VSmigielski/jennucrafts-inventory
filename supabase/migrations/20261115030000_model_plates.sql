-- Plates: a model can be printed as several plates (e.g. a lamp = base plate +
-- shade plate). Each plate has a name and a print time, and holds some of the
-- model's filament parts.
--
--   * products.print_minutes = sum of its plates' times (null if none set)
--   * products.grams_per_unit = sum of all parts (unchanged rule)
--   * Reserving a model still reserves every part of every plate together.
--
-- Existing models get one plate, "Plate 1", with their current print time.
-- A part added without a plate goes on the model's first plate.

create table public.model_plates (
  id            uuid primary key default gen_random_uuid(),
  product_id    uuid not null references public.products (id) on delete cascade,
  name          text not null default 'Plate 1' check (length(trim(name)) between 1 and 60),
  print_minutes integer check (print_minutes is null or print_minutes > 0),
  position      integer not null default 0,
  created_at    timestamptz not null default now()
);

comment on table public.model_plates is 'Build plates of a model: name and slicer print time; filament parts belong to a plate.';

create index model_plates_by_product on public.model_plates (product_id, position, created_at);

alter table public.model_plates enable row level security;
grant select, insert, update, delete on public.model_plates to authenticated;

create policy "App users can read model plates"   on public.model_plates for select to authenticated using ((select private.is_app_user()));
create policy "App users can add model plates"    on public.model_plates for insert to authenticated with check ((select private.is_app_user()));
create policy "App users can edit model plates"   on public.model_plates for update to authenticated using ((select private.is_app_user())) with check ((select private.is_app_user()));
create policy "App users can delete model plates" on public.model_plates for delete to authenticated using ((select private.is_app_user()));

alter table public.model_parts
  add column plate_id uuid references public.model_plates (id) on delete cascade;

-- One plate per existing model, carrying its print time; all parts go on it.
insert into public.model_plates (product_id, name, print_minutes)
select id, 'Plate 1', print_minutes from public.products;

update public.model_parts mp
   set plate_id = pl.id
  from public.model_plates pl
 where pl.product_id = mp.product_id;

-- A part without a plate goes on the model's first plate (created if needed),
-- so create_model and older callers keep working.
create function private.default_part_plate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.plate_id is null then
    select id into new.plate_id
      from public.model_plates
     where product_id = new.product_id
     order by position, created_at
     limit 1;
    if new.plate_id is null then
      insert into public.model_plates (product_id, name) values (new.product_id, 'Plate 1')
      returning id into new.plate_id;
    end if;
  elsif not exists (select 1 from public.model_plates where id = new.plate_id and product_id = new.product_id) then
    raise exception 'That plate belongs to another model.' using errcode = '22023', hint = 'wrong_plate';
  end if;
  return new;
end;
$$;

create trigger model_parts_default_plate
before insert or update of plate_id, product_id on public.model_parts
for each row execute function private.default_part_plate();

-- Keep products.print_minutes = sum of plate times; a model keeps at least one plate.
create function private.sync_model_minutes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product uuid := coalesce(new.product_id, old.product_id);
begin
  if not exists (select 1 from public.model_plates where product_id = v_product) then
    if exists (select 1 from public.products where id = v_product) then
      raise exception 'A model needs at least one plate.' using errcode = 'P0001', hint = 'last_plate';
    end if;
    return null;
  end if;

  update public.products p
     set print_minutes = (select sum(print_minutes) from public.model_plates where product_id = v_product)
   where p.id = v_product
     and p.print_minutes is distinct from (select sum(print_minutes) from public.model_plates where product_id = v_product);
  return null;
end;
$$;

create trigger model_plates_sync_minutes
after insert or update or delete on public.model_plates
for each row execute function private.sync_model_minutes();

-- ---------------------------------------------------------------------------
-- propose_model: same as before, plus the plate of each part and a plates list.
-- ---------------------------------------------------------------------------

create or replace function public.propose_model(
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
    select mp.id as part_id, mp.label, mp.grams, pl.name as plate,
           coalesce((p_spools ->> mp.id::text)::uuid, mp.default_spool_id) as spool_id
      from public.model_parts mp
      left join public.model_plates pl on pl.id = mp.plate_id
     where mp.product_id = p_product_id
     order by pl.position, pl.created_at, mp.position, mp.created_at
  loop
    if r.spool_id is null then
      raise exception 'Choose a filament for the "%" part of %.', r.label, v_product.name
        using errcode = '22023', hint = 'part_without_spool';
    end if;
    v_parts := v_parts || jsonb_build_object(
      'part_id', r.part_id, 'label', r.label, 'plate', r.plate, 'grams_per_unit', r.grams,
      'grams_needed', r.grams * p_quantity, 'spool_id', r.spool_id);
  end loop;

  -- Per-spool totals (parts sharing a spool add up), then decorate each part.
  with parts as (
    select (e.val ->> 'part_id')::uuid        as part_id,
           e.val ->> 'label'                  as label,
           e.val ->> 'plate'                  as plate,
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
             'part_id', pa.part_id, 'label', pa.label, 'plate', pa.plate,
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
    'print_minutes_per_unit', v_product.print_minutes,
    'print_minutes_total',    v_product.print_minutes * p_quantity,
    'plates', (select coalesce(jsonb_agg(jsonb_build_object(
                  'plate_id', pl.id, 'name', pl.name,
                  'print_minutes', pl.print_minutes,
                  'print_minutes_total', pl.print_minutes * p_quantity)
                order by pl.position, pl.created_at), '[]'::jsonb)
                 from public.model_plates pl where pl.product_id = p_product_id),
    'parts',          v_spools,
    'fits',           not exists (select 1 from jsonb_array_elements(v_spools) e where (e ->> 'fits')::boolean = false),
    'cost_paid',      case when exists (select 1 from jsonb_array_elements(v_spools) e where e ->> 'paid_price_per_kg' is null)
                           then null
                           else (select sum((e ->> 'cost_paid')::numeric) from jsonb_array_elements(v_spools) e) end,
    'parts_without_price', (select count(*) from jsonb_array_elements(v_spools) e where e ->> 'paid_price_per_kg' is null)
  );
end;
$$;

