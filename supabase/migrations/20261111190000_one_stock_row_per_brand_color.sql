-- One stock row per brand + color.
--
-- Spools of the same brand and color are interchangeable (you just swap the
-- spool on the printer), so each brand + color is tracked as one total.
-- Adding stock for an existing brand + color adds the grams to that row.
-- Matching ignores upper/lower case and surrounding spaces:
-- "elegoo " + "black" adds to "Elegoo" + "Black".

create unique index spools_one_row_per_brand_color
  on public.spools (lower(trim(brand)), lower(trim(color)));

-- add_spool_stock: insert a new brand + color, or add grams to the existing one.
-- INSERT ... ON CONFLICT DO UPDATE is atomic and takes the same row lock as
-- reserve_filament, so adding stock and reserving can't interfere.
create function public.add_spool_stock(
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
-- The output columns share names with table columns; SQL here means the columns.
#variable_conflict use_column
begin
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
  -- xmax <> 0 means the row already existed and was updated, not inserted.
  returning s.id, s.brand, s.color, s.remaining_grams, (s.xmax <> 0) as merged;
end;
$$;

comment on function public.add_spool_stock(text, text, numeric) is
  'Adds grams to the stock row for a brand + color, creating it if it does not exist yet.';

-- The app now adds stock only through add_spool_stock, so it no longer needs
-- to insert into spools directly.
drop policy "v1: anyone with the app key can add spools" on public.spools;
revoke insert on public.spools from anon, authenticated;

revoke all on function public.add_spool_stock(text, text, numeric) from public;
grant execute on function public.add_spool_stock(text, text, numeric) to anon, authenticated;
