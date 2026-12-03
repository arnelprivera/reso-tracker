-- Super admin: a Communication Committee account that also controls who is on the Committee.
alter table public.profiles add column if not exists is_super boolean not null default false;
grant select (is_super) on public.profiles to anon, authenticated;

create or replace function public.is_super() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and status = 'approved' and role = 'admin' and is_super);
$$;
revoke execute on function public.is_super() from public, anon;
grant execute on function public.is_super() to authenticated;

-- Committee can approve senators and the Governor; only a super admin can add, remove or change Committee accounts
create or replace function public.admin_set_member(target uuid, new_role text, new_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare old_status text; old_role text; target_super boolean;
begin
  if not public.is_admin() then raise exception 'Only the Communication Committee can do this.'; end if;
  if new_role not in ('senator', 'governor', 'admin') or new_status not in ('pending', 'approved', 'rejected') then
    raise exception 'Unknown role or status.';
  end if;
  if target = (select auth.uid()) and (new_role <> 'admin' or new_status <> 'approved') then
    raise exception 'You can''t remove your own committee access.';
  end if;
  select status, role, is_super into old_status, old_role, target_super from public.profiles where id = target;
  if not public.is_super() and (old_role = 'admin' or new_role = 'admin' or target_super) then
    raise exception 'Only a super admin can add, remove or change Communication Committee accounts.';
  end if;
  update public.profiles set role = new_role, status = new_status,
    is_super = case when new_role = 'admin' and new_status = 'approved' then is_super else false end
  where id = target;
  if old_status is distinct from new_status then
    insert into public.notifications (user_id, text, href) values (target,
      case new_status when 'approved' then 'Your account was approved. You can now submit resolutions.'
                      when 'rejected' then 'Your account request was not approved. Contact the Communication Committee.'
                      else 'Your account is waiting for approval again.' end, '#/dashboard');
  end if;
end $$;

-- Super admin: give or take super admin from another Committee member
create or replace function public.super_set_super(target uuid, make_super boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super() then raise exception 'Only a super admin can do this.'; end if;
  if target = (select auth.uid()) and not make_super then raise exception 'You can''t remove your own super admin access.'; end if;
  if make_super and not exists (select 1 from public.profiles where id = target and role = 'admin' and status = 'approved') then
    raise exception 'Make them Communication Committee first.';
  end if;
  update public.profiles set is_super = make_super where id = target;
  insert into public.notifications (user_id, text, href) values (target,
    case when make_super then 'You are now a super admin. You can manage Communication Committee accounts.'
         else 'Your super admin access was removed.' end, '#/members');
end $$;
revoke execute on function public.super_set_super(uuid, boolean) from public, anon;
grant execute on function public.super_set_super(uuid, boolean) to authenticated;

-- First super admin: set once by hand for the account that set the system up
-- update public.profiles set is_super = true where email = 'you@example.com' and role = 'admin' and status = 'approved';
