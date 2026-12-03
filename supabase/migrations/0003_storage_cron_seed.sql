-- Private bucket for resolution files (PDF and Word, 20 MB max)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('resolutions', 'resolutions', false, 20971520,
  array['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do nothing;

create policy "Members upload to own folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'resolutions' and public.is_approved() and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Members read resolution files" on storage.objects for select to authenticated
  using (bucket_id = 'resolutions' and public.is_approved());
create policy "Anyone reads published resolution files" on storage.objects for select to anon, authenticated
  using (bucket_id = 'resolutions' and exists (
    select 1 from public.resolutions r where r.file_path = storage.objects.name and r.status in ('published', 'archived')));
create policy "Committee deletes files" on storage.objects for delete to authenticated
  using (bucket_id = 'resolutions' and public.is_admin());

-- Nightly job at 00:05 Philippine time (16:05 UTC)
create extension if not exists pg_cron;
select cron.schedule('reso-nightly', '5 16 * * *', $$select public.run_nightly_internal()$$);

-- Starting categories (the committee can add more)
insert into public.categories (name) values
  ('Academic Affairs'), ('Student Welfare'), ('Finance & Budget'),
  ('Events & Culture'), ('Campus Facilities'), ('Governance')
on conflict (name) do nothing;
