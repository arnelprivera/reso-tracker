-- Core tables for the resolution tracker
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  email text not null default '',
  role text not null default 'senator' check (role in ('senator','governor','admin')),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  position_title text,
  photo_url text,
  created_at timestamptz not null default now()
);

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  created_at timestamptz not null default now()
);

create table public.sessions (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  session_date date not null,
  session_time time not null default '13:00',
  status text not null default 'upcoming' check (status in ('upcoming','held')),
  created_at timestamptz not null default now()
);
create index sessions_date_idx on public.sessions(session_date);

create table public.resolutions (
  id uuid primary key default gen_random_uuid(),
  number text unique,
  title text not null check (char_length(title) between 3 and 200),
  author_id uuid not null default auth.uid() references public.profiles(id) on delete restrict,
  category_id uuid references public.categories(id) on delete set null,
  tags text[] not null default '{}',
  session_id uuid references public.sessions(id) on delete set null,
  status text not null default 'submitted' check (status in ('submitted','presented','published','archived')),
  carry_count int not null default 0,
  agenda_position int,
  file_path text,
  file_name text,
  file_type text check (file_type in ('pdf','word')),
  summary text not null default '',
  summary_status text not null default 'none' check (summary_status in ('none','pending','draft','approved')),
  submitted_at timestamptz not null default now(),
  presented_at timestamptz,
  published_at timestamptz
);
create index resolutions_session_idx on public.resolutions(session_id);
create index resolutions_author_idx on public.resolutions(author_id);
create index resolutions_status_idx on public.resolutions(status);
create index resolutions_category_idx on public.resolutions(category_id);

create table public.resolution_events (
  id bigint generated always as identity primary key,
  resolution_id uuid not null references public.resolutions(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  text text not null,
  created_at timestamptz not null default now()
);
create index resolution_events_reso_idx on public.resolution_events(resolution_id);
create index resolution_events_actor_idx on public.resolution_events(actor_id);

create table public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  text text not null,
  href text not null default '#/dashboard',
  read boolean not null default false,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications(user_id);

-- Emails waiting to be sent from the council Gmail (a sender function is added later)
create table public.email_queue (
  id bigint generated always as identity primary key,
  to_user uuid references public.profiles(id) on delete cascade,
  to_email text not null,
  subject text not null,
  body text not null,
  kind text not null,
  dedupe_key text unique,
  status text not null default 'queued' check (status in ('queued','sent','failed')),
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index email_queue_user_idx on public.email_queue(to_user);

-- Helpers
create or replace function public.today_ph() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'Asia/Manila')::date $$;

create or replace function public.is_approved() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and status = 'approved')
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and status = 'approved' and role = 'admin')
$$;

-- Row level security
alter table public.profiles enable row level security;
alter table public.categories enable row level security;
alter table public.sessions enable row level security;
alter table public.resolutions enable row level security;
alter table public.resolution_events enable row level security;
alter table public.notifications enable row level security;
alter table public.email_queue enable row level security;

-- profiles: the public sees approved members' public fields only (never email)
create policy "Public sees approved members" on public.profiles for select to anon using (status = 'approved');
create policy "Members see members" on public.profiles for select to authenticated
  using (id = (select auth.uid()) or public.is_admin() or (status = 'approved' and public.is_approved()));
create policy "Members edit own profile" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
revoke select, insert, update, delete on public.profiles from anon;
grant select (id, full_name, role, status, position_title, photo_url) on public.profiles to anon;
revoke insert, update, delete on public.profiles from authenticated;
grant update (full_name, position_title, photo_url) on public.profiles to authenticated;

-- categories and sessions: everyone reads, committee writes
create policy "Anyone reads categories" on public.categories for select to anon, authenticated using (true);
create policy "Committee manages categories" on public.categories for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Anyone reads sessions" on public.sessions for select to anon, authenticated using (true);
create policy "Committee manages sessions" on public.sessions for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- resolutions
create policy "Public reads published" on public.resolutions for select to anon using (status in ('published','archived'));
create policy "Members read all" on public.resolutions for select to authenticated using (status in ('published','archived') or public.is_approved());
create policy "Approved members submit" on public.resolutions for insert to authenticated
  with check (public.is_approved() and author_id = (select auth.uid()));
create policy "Authors edit own submitted, committee edits any" on public.resolutions for update to authenticated
  using ((author_id = (select auth.uid()) and status = 'submitted' and public.is_approved()) or public.is_admin())
  with check (author_id = (select auth.uid()) or public.is_admin());
create policy "Committee deletes" on public.resolutions for delete to authenticated using (public.is_admin());

-- events
create policy "Members read history" on public.resolution_events for select to authenticated using (public.is_approved());
create policy "Members add history" on public.resolution_events for insert to authenticated
  with check (public.is_approved() and actor_id = (select auth.uid()));

-- notifications: only your own
create policy "Read own notifications" on public.notifications for select to authenticated using (user_id = (select auth.uid()));
create policy "Mark own notifications read" on public.notifications for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke insert, update, delete on public.notifications from authenticated, anon;
grant update (read) on public.notifications to authenticated;

-- email queue: committee can see the outbox
create policy "Committee reads outbox" on public.email_queue for select to authenticated using (public.is_admin());
revoke insert, update, delete on public.email_queue from authenticated, anon;
