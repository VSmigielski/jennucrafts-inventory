-- Print time per model, from the slicer estimate (minutes per print).
-- Shown in the app and returned by propose_model so the reserve form and the
-- assistant can show the total time for an order (quantity × time, i.e. if the
-- items are printed one after another).

alter table public.products
  add column print_minutes integer check (print_minutes is null or print_minutes > 0);

comment on column public.products.print_minutes is 'Slicer estimate of print time per item, in minutes.';

-- Same function as before, plus print time in the result.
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
    'print_minutes_per_unit', v_product.print_minutes,
    'print_minutes_total',    v_product.print_minutes * p_quantity,
    'parts',          v_spools,
    'fits',           not exists (select 1 from jsonb_array_elements(v_spools) e where (e ->> 'fits')::boolean = false),
    'cost_paid',      case when exists (select 1 from jsonb_array_elements(v_spools) e where e ->> 'paid_price_per_kg' is null)
                           then null
                           else (select sum((e ->> 'cost_paid')::numeric) from jsonb_array_elements(v_spools) e) end,
    'parts_without_price', (select count(*) from jsonb_array_elements(v_spools) e where e ->> 'paid_price_per_kg' is null)
  );
end;
$$;

