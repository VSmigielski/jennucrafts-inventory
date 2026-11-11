-- Edit a spool row: brand, color and remaining grams.
--
-- Rules (enforced here and by existing constraints):
--   * remaining grams can't drop below what is reserved (spools_guard_remaining trigger)
--   * a row can't be renamed to a brand + color another row already has
--     (spools_one_row_per_brand_color unique index)
-- The row lock is the same one reserve_filament takes, so an edit and a
-- reservation on the same spool can't interleave.

create function public.update_spool(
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

comment on function public.update_spool(uuid, text, text, numeric) is
  'Edits brand, color and remaining grams of a spool, keeping reservations and the one-row-per-brand-color rule intact.';

revoke all on function public.update_spool(uuid, text, text, numeric) from public;
grant execute on function public.update_spool(uuid, text, text, numeric) to anon, authenticated;
