-- Products with saved slicer estimates, and reserving by product + quantity.
--
-- A product is something you print repeatedly ("Card stand", 32 g per print,
-- from Elegoo Slicer). reserve_product works out the grams on the server
-- (quantity × grams per print) and reserves them through reserve_filament, so
-- the stock check and row lock are exactly the same as a manual reservation.

create table public.products (
  id             uuid primary key default gen_random_uuid(),
  name           text not null check (length(trim(name)) between 1 and 120),
  grams_per_unit numeric(10, 2) not null check (grams_per_unit > 0),
  notes          text check (notes is null or length(notes) <= 500),
  created_at     timestamptz not null default now()
);

comment on table public.products is 'Things you print, with the slicer estimate of grams per print.';

create unique index products_unique_name on public.products (lower(trim(name)));

alter table public.reservations
  add column product_id uuid references public.products (id) on delete set null,
  add column quantity   integer check (quantity is null or quantity > 0);

alter table public.products enable row level security;

grant select, insert, update, delete on public.products to authenticated;

create policy "App users can read products"
  on public.products for select to authenticated
  using ((select private.is_app_user()));

create policy "App users can add products"
  on public.products for insert to authenticated
  with check ((select private.is_app_user()));

create policy "App users can edit products"
  on public.products for update to authenticated
  using ((select private.is_app_user()))
  with check ((select private.is_app_user()));

create policy "App users can delete products"
  on public.products for delete to authenticated
  using ((select private.is_app_user()));

-- ---------------------------------------------------------------------------

create function public.reserve_product(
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
  v_product public.products;
  v_row     public.reservations;
begin
  if not private.is_app_user() then
    raise exception 'This account does not have access to JennuCrafts Inventory.'
      using errcode = '42501', hint = 'not_allowed';
  end if;

  if p_quantity is null or p_quantity < 1 then
    raise exception 'Quantity must be at least 1.'
      using errcode = '22023', hint = 'invalid_quantity';
  end if;

  select * into v_product from public.products p where p.id = p_product_id;
  if not found then
    raise exception 'Product not found.'
      using errcode = 'P0002', hint = 'product_not_found';
  end if;

  -- Same stock check, lock and error messages as a manual reservation.
  v_row := public.reserve_filament(
    p_spool_id,
    v_product.grams_per_unit * p_quantity,
    format('%s× %s', p_quantity, v_product.name)
  );

  update public.reservations r
     set product_id = v_product.id, quantity = p_quantity
   where r.id = v_row.id
  returning * into v_row;

  return v_row;
end;
$$;

comment on function public.reserve_product(uuid, integer, uuid) is
  'Reserves quantity × the product''s grams per print on a spool, with the same stock check as reserve_filament.';

revoke all on function public.reserve_product(uuid, integer, uuid) from public, anon;
grant execute on function public.reserve_product(uuid, integer, uuid) to authenticated;
