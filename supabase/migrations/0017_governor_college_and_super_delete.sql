-- Governors represent a college; it shows on the public member list as e.g. "CITE Governor".
alter table public.profiles add column if not exists college text
  check (college is null or college in ('CITE', 'CAS', 'CBM', 'CTE', 'CET', 'COA'));
grant select (college) on public.profiles to anon;
grant update (college) on public.profiles to authenticated;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r text := coalesce(new.raw_user_meta_data->>'role', 'senator');
  nm text := coalesce(nullif(trim(new.raw_user_meta_data->>'full_name'), ''), split_part(new.email, '@', 1));
  c text := upper(nullif(trim(new.raw_user_meta_data->>'college'), ''));
begin
  if r not in ('senator', 'governor') then r := 'senator'; end if;
  if r <> 'governor' or c not in ('CITE', 'CAS', 'CBM', 'CTE', 'CET', 'COA') then c := null; end if;
  insert into public.profiles (id, full_name, email, role, status, position_title, college)
  values (new.id, nm, new.email, r, 'pending', nullif(trim(new.raw_user_meta_data->>'position_title'), ''), c);
  insert into public.notifications (user_id, text, href)
  select p.id, nm || ' signed up as ' || coalesce(c || ' ', '') || initcap(r) || ' and is waiting for your approval', '#/members'
  from public.profiles p where p.role = 'admin' and p.status = 'approved' and p.is_super;
  return new;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- Super admin: set any governor's college
create or replace function public.admin_set_college(target uuid, c text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super() then raise exception 'Only the super admin can change other members.'; end if;
  if c is not null and c not in ('CITE', 'CAS', 'CBM', 'CTE', 'CET', 'COA') then raise exception 'Unknown college.'; end if;
  update public.profiles set college = c where id = target;
end $$;
revoke execute on function public.admin_set_college(uuid, text) from public, anon;
grant execute on function public.admin_set_college(uuid, text) to authenticated;

-- Only the super admin deletes resolutions (published ones included). Its history rows go with it (on delete cascade).
drop policy if exists "Committee deletes" on public.resolutions;
create policy "Super admin deletes" on public.resolutions for delete to authenticated using ((select public.is_super()));
