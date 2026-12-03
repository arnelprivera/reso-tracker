-- The public site shows one combined list of legislative members, with one group photo ('all')
alter table public.group_photos drop constraint if exists group_photos_role_check;
alter table public.group_photos add constraint group_photos_role_check check (role in ('all','governor','senator','admin'));
