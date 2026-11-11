-- Assistant support.
--
-- propose_reservation: read-only. Works out quantity × grams per print for a
--   model on a spool and whether it fits, without reserving anything. The
--   assistant uses it so the numbers it shows come from the database, never
--   from the language model. Approving a proposal in the app calls
--   reserve_product, which repeats the check under a row lock.
--
-- assistant_runs: a log of each request (what was asked, which tools ran,
--   what was proposed, and which reservation it led to if approved).

create function public.propose_reservation(
  p_product_id uuid,
  p_quantity   integer,
  p_spool_id   uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_product public.products;
  v_stock   record;
  v_needed  numeric(10, 2);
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
    raise exception 'Model not found.' using errcode = 'P0002', hint = 'product_not_found';
  end if;

  select * into v_stock from public.spool_stock s where s.id = p_spool_id;
  if not found then
    raise exception 'Spool not found.' using errcode = 'P0002', hint = 'spool_not_found';
  end if;

  v_needed := v_product.grams_per_unit * p_quantity;

  return jsonb_build_object(
    'model_id',        v_product.id,
    'model_name',      v_product.name,
    'quantity',        p_quantity,
    'grams_per_unit',  v_product.grams_per_unit,
    'grams_needed',    v_needed,
    'spool_id',        v_stock.id,
    'brand',           v_stock.brand,
    'color',           v_stock.color,
    'remaining_grams', v_stock.remaining_grams,
    'reserved_grams',  v_stock.reserved_grams,
    'available_grams', v_stock.available_grams,
    'available_after', v_stock.available_grams - v_needed,
    'fits',            v_needed <= v_stock.available_grams,
    'missing_grams',   greatest(v_needed - v_stock.available_grams, 0)
  );
end;
$$;

comment on function public.propose_reservation(uuid, integer, uuid) is
  'Read-only: grams needed for quantity × model on a spool and whether it fits. Reserves nothing.';

revoke all on function public.propose_reservation(uuid, integer, uuid) from public, anon;
grant execute on function public.propose_reservation(uuid, integer, uuid) to authenticated;

-- ---------------------------------------------------------------------------

create table public.assistant_runs (
  id                      uuid primary key default gen_random_uuid(),
  user_id                 uuid not null default auth.uid() references auth.users (id) on delete cascade,
  prompt                  text not null,
  reply                   text,
  tool_calls              jsonb not null default '[]'::jsonb,
  proposals               jsonb not null default '[]'::jsonb,
  model                   text,
  input_tokens            integer,
  output_tokens           integer,
  error                   text,
  approved_reservation_id uuid references public.reservations (id) on delete set null,
  created_at              timestamptz not null default now()
);

comment on table public.assistant_runs is 'Log of assistant requests: prompt, tool calls, proposals and the reservation an approval created.';

create index assistant_runs_recent on public.assistant_runs (created_at desc);

alter table public.assistant_runs enable row level security;

grant select, insert, update on public.assistant_runs to authenticated;

create policy "App users can read assistant runs"
  on public.assistant_runs for select to authenticated
  using ((select private.is_app_user()));

create policy "App users can log assistant runs"
  on public.assistant_runs for insert to authenticated
  with check ((select private.is_app_user()) and user_id = (select auth.uid()));

create policy "App users can mark runs approved"
  on public.assistant_runs for update to authenticated
  using ((select private.is_app_user()))
  with check ((select private.is_app_user()));
