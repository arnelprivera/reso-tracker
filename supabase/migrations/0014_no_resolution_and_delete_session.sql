-- 1) "I have no resolution for this session": a member can say so while submissions are open.
--    They stop getting deadline reminders and count as having responded.
create table if not exists public.session_no_resolution (
  session_id uuid not null references public.sessions(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (session_id, user_id)
);
alter table public.session_no_resolution enable row level security;
drop policy if exists "Members read no-resolution answers" on public.session_no_resolution;
create policy "Members read no-resolution answers" on public.session_no_resolution for select to authenticated
  using ((select public.is_approved()));
revoke all on public.session_no_resolution from anon, authenticated;
grant select on public.session_no_resolution to authenticated;

create or replace function public.set_no_resolution(sid uuid, has_none boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare s record; uid uuid := (select auth.uid());
begin
  if not public.is_approved() then raise exception 'Your account isn''t approved yet.'; end if;
  select se.title, se.status, public.session_opens_at(se) as opens, public.session_closes_at(se) as closes into s
    from public.sessions se where se.id = sid;
  if s.title is null then raise exception 'Session not found.'; end if;
  if s.status <> 'upcoming' or s.opens is null or s.opens > now() or s.closes <= now() then
    raise exception 'Submissions for this session are closed.';
  end if;
  if has_none then
    if exists (select 1 from public.resolutions where session_id = sid and author_id = uid and status <> 'rejected') then
      raise exception 'You already submitted a resolution for this session.';
    end if;
    insert into public.session_no_resolution (session_id, user_id) values (sid, uid) on conflict do nothing;
  else
    delete from public.session_no_resolution where session_id = sid and user_id = uid;
  end if;
end $$;
revoke execute on function public.set_no_resolution(uuid, boolean) from public, anon;
grant execute on function public.set_no_resolution(uuid, boolean) to authenticated;

-- Submitting a resolution later replaces the "no resolution" answer
create or replace function public.resolutions_clear_no_resolution() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.session_no_resolution where session_id = new.session_id and user_id = new.author_id;
  return new;
end $$;
revoke execute on function public.resolutions_clear_no_resolution() from public, anon, authenticated;
drop trigger if exists resolutions_clear_no_resolution on public.resolutions;
create trigger resolutions_clear_no_resolution after insert on public.resolutions
  for each row execute function public.resolutions_clear_no_resolution();

-- Reminders skip members who said they have no resolution; the close email mentions it
create or replace function public.run_submission_jobs() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s record; m record; due int; n int; mine int; said_none boolean;
  opened int := 0; reminded int := 0; closed int := 0;
  closes_txt text; when_txt text; ep bigint;
begin
  for s in select se.*, public.session_opens_at(se) as opens, public.session_closes_at(se) as closes
           from public.sessions se where se.status = 'upcoming' order by se.session_date loop
    closes_txt := to_char(s.closes at time zone 'Asia/Manila', 'FMDay FMDD FMMonth, FMHH12:MI AM');
    ep := extract(epoch from s.closes)::bigint;

    if s.opens <= now() and s.closes > now() then
      if s.announced_at is null or s.announced_closes_at is distinct from s.closes then
        for m in select id, email, full_name from public.profiles where status = 'approved' loop
          insert into public.email_queue (to_user, to_email, subject, body, kind, dedupe_key) values (m.id, m.email,
            case when s.announced_at is null then 'Submissions open: ' else 'Deadline changed: ' end || s.title,
            'Hi ' || m.full_name || ',' || chr(10) || chr(10) ||
            'Submissions for ' || s.title || ' (' || to_char(s.session_date, 'FMDay FMDD FMMonth') || ') are open until ' || closes_txt || ' (Philippine time).' ||
            coalesce(chr(10) || chr(10) || nullif(trim(s.description), ''), '') || chr(10) || chr(10) ||
            'Submit your resolution in the council portal before then. If you have no resolution this time, say so in the portal and the reminders stop. Submissions close automatically at the deadline.',
            'open', 'open:' || s.id || ':' || m.id || ':' || ep) on conflict (dedupe_key) do nothing;
          get diagnostics n = row_count;
          if n > 0 then
            opened := opened + 1;
            insert into public.notifications (user_id, text, href) values (m.id,
              case when s.announced_at is null then 'Submissions for ' || s.title || ' are open until ' else 'New deadline for ' || s.title || ': ' end || closes_txt, '#/submit');
          end if;
        end loop;
        update public.sessions set announced_at = coalesce(announced_at, now()), announced_closes_at = s.closes, close_notice_at = null where id = s.id;
        continue;
      end if;

      select min(x) into due from unnest(s.reminder_hours) x where now() >= s.closes - make_interval(hours => x);
      if due is not null and s.closes - make_interval(hours => due) > s.announced_at then
        when_txt := case when due >= 48 and due % 24 = 0 then 'in ' || (due / 24) || ' days'
                         when due = 24 then 'in 1 day' when due = 1 then 'in 1 hour' else 'in ' || due || ' hours' end;
        for m in select p.id, p.email, p.full_name from public.profiles p
                 where p.status = 'approved' and p.role in ('senator', 'governor')
                   and not exists (select 1 from public.resolutions r where r.session_id = s.id and r.author_id = p.id and r.status <> 'rejected')
                   and not exists (select 1 from public.session_no_resolution x where x.session_id = s.id and x.user_id = p.id) loop
          insert into public.email_queue (to_user, to_email, subject, body, kind, dedupe_key) values (m.id, m.email,
            'Reminder: submissions for ' || s.title || ' close ' || when_txt,
            'Hi ' || m.full_name || ',' || chr(10) || chr(10) ||
            'Submissions for ' || s.title || ' close ' || when_txt || ', on ' || closes_txt || ' (Philippine time).' || chr(10) || chr(10) ||
            'You haven''t submitted a resolution for this session yet. Submit it in the council portal before the deadline. If you have no resolution this time, choose "I have no resolution" on the Submit page and these reminders stop.',
            'deadline', 'remind:' || s.id || ':' || m.id || ':' || due || ':' || ep) on conflict (dedupe_key) do nothing;
          get diagnostics n = row_count;
          if n > 0 then
            reminded := reminded + 1;
            insert into public.notifications (user_id, text, href) values (m.id, 'Submissions for ' || s.title || ' close ' || when_txt, '#/submit');
          end if;
        end loop;
      end if;

    elsif s.closes <= now() and s.announced_at is not null and s.close_notice_at is null then
      for m in select id, email, full_name, role from public.profiles where status = 'approved' loop
        select count(*) into mine from public.resolutions r where r.session_id = s.id and r.author_id = m.id and r.status <> 'rejected';
        said_none := exists (select 1 from public.session_no_resolution x where x.session_id = s.id and x.user_id = m.id);
        insert into public.email_queue (to_user, to_email, subject, body, kind, dedupe_key) values (m.id, m.email,
          'Submissions closed: ' || s.title,
          'Hi ' || m.full_name || ',' || chr(10) || chr(10) ||
          'The submission period for ' || s.title || ' (' || to_char(s.session_date, 'FMDay FMDD FMMonth') || ') officially closed on ' || closes_txt || '.' || chr(10) || chr(10) ||
          case when mine > 0 then 'You submitted ' || mine || ' resolution' || case when mine > 1 then 's' else '' end || ' for this session. You can follow its status in the council portal.'
               when said_none then 'You said you had no resolution for this session. Thank you for letting the Committee know.'
               when m.role = 'admin' then 'You can review the submissions in the council portal.'
               else 'You didn''t submit a resolution for this session. You''ll be emailed when the next submission period opens.' end,
          'closed', 'closed:' || s.id || ':' || m.id || ':' || ep) on conflict (dedupe_key) do nothing;
        get diagnostics n = row_count;
        if n > 0 then
          closed := closed + 1;
          insert into public.notifications (user_id, text, href) values (m.id, 'Submissions for ' || s.title || ' are now closed', '#/submit');
        end if;
      end loop;
      update public.sessions set close_notice_at = now() where id = s.id;
    end if;
  end loop;
  return jsonb_build_object('opened', opened, 'reminded', reminded, 'closed', closed);
end $$;
revoke execute on function public.run_submission_jobs() from public, anon, authenticated;

-- 2) Only a super admin can delete a session. The Committee still adds and edits sessions.
drop policy if exists "Committee manages sessions" on public.sessions;
drop policy if exists "Committee adds sessions" on public.sessions;
drop policy if exists "Committee edits sessions" on public.sessions;
create policy "Committee adds sessions" on public.sessions for insert to authenticated with check ((select public.is_admin()));
create policy "Committee edits sessions" on public.sessions for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

create or replace function public.super_delete_session(sid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare n int; t text;
begin
  if not public.is_super() then raise exception 'Only the super admin can delete a session.'; end if;
  select title into t from public.sessions where id = sid;
  if t is null then raise exception 'Session not found.'; end if;
  select count(*) into n from public.resolutions where session_id = sid and status <> 'rejected';
  if n > 0 then
    raise exception '% has % resolution%. Delete or move them first, so nothing is lost.', t, n, case when n > 1 then 's' else '' end;
  end if;
  update public.resolutions set session_id = null where session_id = sid; -- rejected ones stay, without a session
  delete from public.sessions where id = sid;
end $$;
revoke execute on function public.super_delete_session(uuid) from public, anon;
grant execute on function public.super_delete_session(uuid) to authenticated;
