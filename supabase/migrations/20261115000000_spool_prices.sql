-- Spool prices: a regular (list) price and the price actually paid, per kg.
--
-- Each brand + color row is one total, possibly bought in several purchases at
-- different prices. The row keeps a weighted average of both prices, weighted
-- by grams: adding 3 kg at €12/kg to 6 kg at €15/kg gives €14/kg.
-- Every addition is logged in stock_purchases with its own prices.
--
-- If a row has stock but no price yet, the first priced purchase sets the
-- price for the whole row (edit the row to correct it).

alter table public.spools
  add column regular_price_per_kg numeric(10, 2) check (regular_price_per_kg is null or regular_price_per_kg >= 0),
  add column paid_price_per_kg    numeric(10, 2) check (paid_price_per_kg is null or paid_price_per_kg >= 0);

comment on column public.spools.regular_price_per_kg is 'Weighted-average regular (list) price per kg.';
comment on column public.spools.paid_price_per_kg    is 'Weighted-average price actually paid per kg (at cost / bulk discount).';

create table public.stock_purchases (
  id                   uuid primary key default gen_random_uuid(),
  spool_id             uuid not null references public.spools (id) on delete cascade,
  grams                numeric(10, 2) not null check (grams > 0),
  regular_price_per_kg numeric(10, 2) check (regular_price_per_kg is null or regular_price_per_kg >= 0),
  paid_price_per_kg    numeric(10, 2) check (paid_price_per_kg is null or paid_price_per_kg >= 0),
  created_at           timestamptz not null default now()
);

comment on table public.stock_purchases is 'Each stock addition with the prices of that purchase.';

create index stock_purchases_by_spool on public.stock_purchases (spool_id, created_at desc);

alter table public.stock_purchases enable row level security;
grant select on public.stock_purchases to authenticated;

create policy "App users can read stock purchases"
  on public.stock_purchases for select to authenticated
  using ((select private.is_app_user()));

-- New columns go at the end so the view can be replaced in place.
create or replace view public.spool_stock
with (security_invoker = true) as
select
  s.id,
  s.brand,
  s.color,
  s.remaining_grams,
  coalesce(r.reserved_grams, 0)::numeric(10, 2)                     as reserved_grams,
  (s.remaining_grams - coalesce(r.reserved_grams, 0))::numeric(10, 2) as available_grams,
  s.created_at,
  s.regular_price_per_kg,
  s.paid_price_per_kg
from public.spools s
left join (
  select spool_id, sum(grams) as reserved_grams
  from public.reservations
  where status = 'reserved'
  group by spool_id
) r on r.spool_id = s.id;

-- ---------------------------------------------------------------------------
-- add_spool_stock: now takes optional prices and averages them in.
-- (The old 3-argument version is dropped so calls aren't ambiguous; existing
-- 3-argument calls still work because the prices default to null.)
-- ---------------------------------------------------------------------------

drop function public.add_spool_stock(text, text, numeric);

create function public.add_spool_stock(
  p_brand                text,
  p_color                text,
  p_grams                numeric,
  p_regular_price_per_kg numeric default null,
  p_paid_price_per_kg    numeric default null
)
returns table (
  id                   uuid,
  brand                text,
  color                text,
  remaining_grams      numeric,
  merged               boolean,
  regular_price_per_kg numeric,
  paid_price_per_kg    numeric
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_id     uuid;
  v_merged boolean;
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

  if (p_regular_price_per_kg is not null and p_regular_price_per_kg < 0)
     or (p_paid_price_per_kg is not null and p_paid_price_per_kg < 0) then
    raise exception 'Prices can''t be negative.'
      using errcode = '22023', hint = 'invalid_price';
  end if;

  insert into public.spools as s (brand, color, remaining_grams, regular_price_per_kg, paid_price_per_kg)
  values (trim(p_brand), trim(p_color), p_grams, p_regular_price_per_kg, p_paid_price_per_kg)
  on conflict (lower(trim(brand)), lower(trim(color)))
  do update set
    -- Weighted by grams: (old price × grams on hand + new price × grams added) / total.
    regular_price_per_kg = case
      when excluded.regular_price_per_kg is null then s.regular_price_per_kg
      when s.regular_price_per_kg is null or s.remaining_grams = 0 then excluded.regular_price_per_kg
      else round((s.regular_price_per_kg * s.remaining_grams + excluded.regular_price_per_kg * excluded.remaining_grams)
                 / (s.remaining_grams + excluded.remaining_grams), 2)
    end,
    paid_price_per_kg = case
      when excluded.paid_price_per_kg is null then s.paid_price_per_kg
      when s.paid_price_per_kg is null or s.remaining_grams = 0 then excluded.paid_price_per_kg
      else round((s.paid_price_per_kg * s.remaining_grams + excluded.paid_price_per_kg * excluded.remaining_grams)
                 / (s.remaining_grams + excluded.remaining_grams), 2)
    end,
    remaining_grams = s.remaining_grams + excluded.remaining_grams
  returning s.id, (s.xmax <> 0) into v_id, v_merged;

  insert into public.stock_purchases (spool_id, grams, regular_price_per_kg, paid_price_per_kg)
  values (v_id, p_grams, p_regular_price_per_kg, p_paid_price_per_kg);

  return query
  select s.id, s.brand, s.color, s.remaining_grams, v_merged, s.regular_price_per_kg, s.paid_price_per_kg
    from public.spools s where s.id = v_id;
end;
$$;

comment on function public.add_spool_stock(text, text, numeric, numeric, numeric) is
  'Adds grams (and optional prices per kg) to a brand + color total; prices become a weighted average. Logs the purchase.';

revoke all on function public.add_spool_stock(text, text, numeric, numeric, numeric) from public, anon;
grant execute on function public.add_spool_stock(text, text, numeric, numeric, numeric) to authenticated;

-- ---------------------------------------------------------------------------
-- update_spool: edit also sets the prices directly (corrections).
-- ---------------------------------------------------------------------------

drop function public.update_spool(uuid, text, text, numeric);

create function public.update_spool(
  p_spool_id             uuid,
  p_brand                text,
  p_color                text,
  p_remaining_grams      numeric,
  p_regular_price_per_kg numeric,
  p_paid_price_per_kg    numeric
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

  if (p_regular_price_per_kg is not null and p_regular_price_per_kg < 0)
     or (p_paid_price_per_kg is not null and p_paid_price_per_kg < 0) then
    raise exception 'Prices can''t be negative.'
      using errcode = '22023', hint = 'invalid_price';
  end if;

  perform 1 from public.spools s where s.id = p_spool_id for update;
  if not found then
    raise exception 'Spool not found.'
      using errcode = 'P0002', hint = 'spool_not_found';
  end if;

  begin
    update public.spools s
       set brand                = trim(p_brand),
           color                = trim(p_color),
           remaining_grams      = p_remaining_grams,
           regular_price_per_kg = p_regular_price_per_kg,
           paid_price_per_kg    = p_paid_price_per_kg
     where s.id = p_spool_id
    returning * into v_row;
  exception when unique_violation then
    raise exception 'There is already a % % row. Add the grams there instead.', trim(p_brand), trim(p_color)
      using errcode = '23505', hint = 'duplicate_spool';
  end;

  return v_row;
end;
$$;

comment on function public.update_spool(uuid, text, text, numeric, numeric, numeric) is
  'Edits brand, color, remaining grams and prices of a spool, keeping reservations and the one-row-per-brand-color rule intact.';

revoke all on function public.update_spool(uuid, text, text, numeric, numeric, numeric) from public, anon;
grant execute on function public.update_spool(uuid, text, text, numeric, numeric, numeric) to authenticated;
