-- Files for each model: a photo plus the 3MF / STL files.
--
-- Files live in a private Storage bucket, "model-files", at
--   <product id>/<file id>.<ext>
-- and each one has a row in public.model_files with its original name and kind.
-- Only signed-in app users can upload, list, download or delete; downloads use
-- short-lived signed URLs because the bucket is not public.

insert into storage.buckets (id, name, public, file_size_limit)
values ('model-files', 'model-files', false, 52428800)  -- 50 MB per file
on conflict (id) do nothing;

create table public.model_files (
  id           uuid primary key,
  product_id   uuid not null references public.products (id) on delete cascade,
  kind         text not null check (kind in ('image', '3mf', 'stl')),
  file_name    text not null check (length(file_name) between 1 and 255),
  storage_path text not null unique,
  size_bytes   bigint not null check (size_bytes >= 0),
  created_at   timestamptz not null default now()
);

comment on table public.model_files is 'Photo, 3MF and STL files attached to a model; the bytes are in the model-files bucket.';

create index model_files_by_product on public.model_files (product_id, created_at);

alter table public.model_files enable row level security;

grant select, insert, delete on public.model_files to authenticated;

create policy "App users can read model files"
  on public.model_files for select to authenticated
  using ((select private.is_app_user()));

create policy "App users can add model files"
  on public.model_files for insert to authenticated
  with check ((select private.is_app_user()));

create policy "App users can delete model files"
  on public.model_files for delete to authenticated
  using ((select private.is_app_user()));

-- ---------------------------------------------------------------------------
-- Storage: the bucket is only reachable by app users, only for allowed file
-- types, and only inside the folder of a model that exists.
-- ---------------------------------------------------------------------------

create policy "App users can read model-files"
  on storage.objects for select to authenticated
  using (bucket_id = 'model-files' and (select private.is_app_user()));

create policy "App users can upload model-files"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'model-files'
    and (select private.is_app_user())
    and lower(storage.extension(objects.name)) in ('png', 'jpg', 'jpeg', 'webp', 'gif', 'stl', '3mf')
    and exists (
      select 1 from public.products p
       where p.id::text = (storage.foldername(objects.name))[1]  -- objects.name: products has a name column too
    )
  );

create policy "App users can delete model-files"
  on storage.objects for delete to authenticated
  using (bucket_id = 'model-files' and (select private.is_app_user()));
