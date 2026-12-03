-- Only the super admin approves members, manages website content and uses the monitoring tools.
-- The Communication Committee keeps the resolution workflow and sessions.

create or replace function public.admin_set_member(target uuid, new_role text, new_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare old_status text;
begin
  if not public.is_super() then raise exception 'Only the super admin can approve or change members.'; end if;
  if new_role not in ('senator', 'governor', 'admin') or new_status not in ('pending', 'approved', 'rejected') then
    raise exception 'Unknown role or status.';
  end if;
  if target = (select auth.uid()) and (new_role <> 'admin' or new_status <> 'approved') then
    raise exception 'You can''t remove your own access.';
  end if;
  select status into old_status from public.profiles where id = target;
  update public.profiles set role = new_role, status = new_status,
    is_super = case when new_role = 'admin' and new_status = 'approved' then is_super else false end
  where id = target;
  if old_status is distinct from new_status then
    insert into public.notifications (user_id, text, href) values (target,
      case new_status when 'approved' then 'Your account was approved. You can now submit resolutions.'
                      when 'rejected' then 'Your account request was not approved. Contact the council.'
                      else 'Your account is waiting for approval again.' end, '#/dashboard');
  end if;
end $$;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r text := coalesce(new.raw_user_meta_data->>'role', 'senator');
  nm text := coalesce(nullif(trim(new.raw_user_meta_data->>'full_name'), ''), split_part(new.email, '@', 1));
begin
  if r not in ('senator', 'governor') then r := 'senator'; end if;
  insert into public.profiles (id, full_name, email, role, status, position_title)
  values (new.id, nm, new.email, r, 'pending', nullif(trim(new.raw_user_meta_data->>'position_title'), ''));
  insert into public.notifications (user_id, text, href)
  select p.id, nm || ' signed up as ' || initcap(r) || ' and is waiting for your approval', '#/members'
  from public.profiles p where p.role = 'admin' and p.status = 'approved' and p.is_super;
  return new;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

create or replace function public.admin_set_photo(target uuid, url text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super() then raise exception 'Only the super admin can change other members'' photos.'; end if;
  update public.profiles set photo_url = url where id = target;
end $$;

drop policy if exists "admins manage group photos" on public.group_photos;
create policy "super admin manages group photos" on public.group_photos for all to authenticated
  using ((select public.is_super())) with check ((select public.is_super()));

drop policy if exists "Committee manages categories" on public.categories;
create policy "super admin manages categories" on public.categories for all to authenticated
  using ((select public.is_super())) with check ((select public.is_super()));

drop policy if exists "members upload own photo" on storage.objects;
drop policy if exists "members replace own photo" on storage.objects;
drop policy if exists "members delete own photo" on storage.objects;
create policy "members upload own photo" on storage.objects for insert to authenticated
  with check (bucket_id = 'member-photos' and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_super())));
create policy "members replace own photo" on storage.objects for update to authenticated
  using (bucket_id = 'member-photos' and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_super())));
create policy "members delete own photo" on storage.objects for delete to authenticated
  using (bucket_id = 'member-photos' and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_super())));

drop policy if exists "Committee reads outbox" on public.email_queue;
create policy "super admin reads outbox" on public.email_queue for select to authenticated using ((select public.is_super()));

create or replace function public.run_nightly() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super() then raise exception 'Only the super admin can run the nightly job by hand.'; end if;
  return public.run_nightly_internal();
end $$;
