-- Public bucket for member portraits and group photos shown on the public website
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('member-photos', 'member-photos', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

create policy "photos readable" on storage.objects for select
  using (bucket_id = 'member-photos');
create policy "members upload own photo" on storage.objects for insert to authenticated
  with check (bucket_id = 'member-photos' and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_admin())));
create policy "members replace own photo" on storage.objects for update to authenticated
  using (bucket_id = 'member-photos' and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_admin())));
create policy "members delete own photo" on storage.objects for delete to authenticated
  using (bucket_id = 'member-photos' and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_admin())));

-- One group photo per section of the member list (Governor, Senators, Committee)
create table public.group_photos (
  role text primary key check (role in ('governor','senator','admin')),
  photo_url text,
  updated_at timestamptz not null default now()
);
alter table public.group_photos enable row level security;
create policy "anyone reads group photos" on public.group_photos for select using (true);
create policy "admins manage group photos" on public.group_photos for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
grant select on public.group_photos to anon, authenticated;
grant insert, update, delete on public.group_photos to authenticated;

-- Committee can set a member's photo (they often hold the official portraits)
create or replace function public.admin_set_photo(target uuid, url text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only the Communication Committee can change other members'' photos'; end if;
  update public.profiles set photo_url = url where id = target;
end $$;
revoke execute on function public.admin_set_photo(uuid, text) from public, anon;
grant execute on function public.admin_set_photo(uuid, text) to authenticated;
