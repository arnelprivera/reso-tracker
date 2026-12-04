-- The agenda is written by the Communication Committee, item by item; it is not built from submitted resolutions.
create table if not exists public.agenda_items (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  position int not null default 0,
  title text not null check (length(btrim(title)) between 1 and 300),
  details text check (details is null or length(details) <= 2000),
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists agenda_items_session_idx on public.agenda_items (session_id, position);

alter table public.agenda_items enable row level security;
create policy "Members read the agenda" on public.agenda_items for select to authenticated using ((select public.is_approved()));
create policy "Committee adds agenda items" on public.agenda_items for insert to authenticated with check ((select public.is_admin()));
create policy "Committee edits agenda items" on public.agenda_items for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "Committee removes agenda items" on public.agenda_items for delete to authenticated using ((select public.is_admin()));

-- Committee: save the order of a session's agenda items in one go
create or replace function public.order_agenda_items(sid uuid, ids uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only the Communication Committee can change the agenda'; end if;
  update public.agenda_items a set position = x.pos
    from unnest(ids) with ordinality as x(id, pos)
   where a.id = x.id and a.session_id = sid;
end $$;
revoke execute on function public.order_agenda_items(uuid, uuid[]) from public, anon;
grant execute on function public.order_agenda_items(uuid, uuid[]) to authenticated;
