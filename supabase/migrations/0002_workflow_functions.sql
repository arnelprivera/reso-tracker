-- New sign-ups become pending senators or governors (never admin)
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
  from public.profiles p where p.role = 'admin' and p.status = 'approved';
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Numbering, due session and safe defaults for new resolutions
create or replace function public.resolutions_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  yr text := to_char(public.today_ph(), 'YYYY');
  n int;
begin
  new.author_id := coalesce((select auth.uid()), new.author_id);
  new.status := 'submitted';
  new.carry_count := 0;
  new.agenda_position := null;
  new.presented_at := null;
  new.published_at := null;
  new.submitted_at := now();
  if new.summary_status = 'approved' then new.summary_status := 'draft'; end if;
  select s.id into new.session_id from public.sessions s
    where s.status = 'upcoming' and s.session_date >= public.today_ph()
    order by s.session_date limit 1;
  perform pg_advisory_xact_lock(hashtext('resolution_number'));
  select coalesce(max(split_part(r.number, '-', 3)::int), 0) + 1 into n
    from public.resolutions r where r.number like 'RES-' || yr || '-%';
  new.number := 'RES-' || yr || '-' || lpad(n::text, 3, '0');
  return new;
end $$;
create trigger resolutions_before_insert before insert on public.resolutions
  for each row execute function public.resolutions_before_insert();

create or replace function public.resolutions_after_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare nm text;
begin
  select full_name into nm from public.profiles where id = new.author_id;
  insert into public.resolution_events (resolution_id, actor_id, text)
  values (new.id, new.author_id, case when new.file_path is null then 'Submitted without a file. File to follow' else 'Submitted with file' end);
  insert into public.notifications (user_id, text, href)
  select p.id, coalesce(nm, 'A member') || ' submitted ' || new.number || ' ' || new.title, '#/resolution/' || new.id
  from public.profiles p where p.role = 'admin' and p.status = 'approved' and p.id <> new.author_id;
  return new;
end $$;
create trigger resolutions_after_insert after insert on public.resolutions
  for each row execute function public.resolutions_after_insert();

-- Authors can only edit content; workflow fields belong to the committee and the nightly job
create or replace function public.resolutions_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null or public.is_admin() then return new; end if;
  if new.status is distinct from old.status or new.carry_count is distinct from old.carry_count
     or new.session_id is distinct from old.session_id or new.number is distinct from old.number
     or new.author_id is distinct from old.author_id or new.agenda_position is distinct from old.agenda_position
     or new.presented_at is distinct from old.presented_at or new.published_at is distinct from old.published_at
     or (new.summary_status = 'approved' and old.summary_status is distinct from 'approved') then
    raise exception 'Only the Communication Committee can change that.';
  end if;
  return new;
end $$;
create trigger resolutions_guard before update on public.resolutions
  for each row execute function public.resolutions_guard();

-- Committee: approve, reject or change a member's role
create or replace function public.admin_set_member(target uuid, new_role text, new_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare old_status text;
begin
  if not public.is_admin() then raise exception 'Only the Communication Committee can do this.'; end if;
  if new_role not in ('senator', 'governor', 'admin') or new_status not in ('pending', 'approved', 'rejected') then
    raise exception 'Unknown role or status.';
  end if;
  if target = (select auth.uid()) and (new_role <> 'admin' or new_status <> 'approved') then
    raise exception 'You can''t remove your own committee access.';
  end if;
  select status into old_status from public.profiles where id = target;
  update public.profiles set role = new_role, status = new_status where id = target;
  if old_status is distinct from new_status then
    insert into public.notifications (user_id, text, href) values (target,
      case new_status when 'approved' then 'Your account was approved. You can now submit resolutions.'
                      when 'rejected' then 'Your account request was not approved. Contact the Communication Committee.'
                      else 'Your account is waiting for approval again.' end, '#/dashboard');
  end if;
end $$;

-- Committee: move a resolution through its stages (also used for undo)
create or replace function public.set_resolution_status(rid uuid, new_status text, new_summary text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.resolutions; sess_title text;
begin
  if not public.is_admin() then raise exception 'Only the Communication Committee can do this.'; end if;
  select * into r from public.resolutions where id = rid for update;
  if not found then raise exception 'Resolution not found.'; end if;
  select title into sess_title from public.sessions where id = r.session_id;

  if new_status = 'published' then
    if coalesce(trim(coalesce(new_summary, r.summary)), '') = '' then
      raise exception 'Write a summary before publishing. Visitors see it first.';
    end if;
    update public.resolutions set status = 'published', summary = coalesce(new_summary, summary), summary_status = 'approved',
      presented_at = coalesce(presented_at, now()), published_at = coalesce(published_at, now()) where id = rid;
    insert into public.resolution_events (resolution_id, actor_id, text) values (rid, (select auth.uid()),
      case when r.status = 'archived' then 'Restored to published' else 'Approved summary and published' end);
    if r.status <> 'archived' then
      insert into public.notifications (user_id, text, href) values (r.author_id, r.number || ' is now published on the public website', '#/resolution/' || rid);
    end if;
  elsif new_status = 'presented' then
    update public.resolutions set status = 'presented', presented_at = coalesce(presented_at, now()), published_at = null,
      summary_status = case when summary_status = 'approved' then 'draft' else summary_status end where id = rid;
    insert into public.resolution_events (resolution_id, actor_id, text) values (rid, (select auth.uid()),
      case when r.status = 'submitted' then 'Marked as presented' || coalesce(' at ' || sess_title, '') else 'Moved back to presented' end);
    if r.status = 'submitted' then
      insert into public.notifications (user_id, text, href) values (r.author_id, r.number || ' was marked as presented', '#/resolution/' || rid);
    end if;
  elsif new_status = 'archived' then
    update public.resolutions set status = 'archived' where id = rid;
    insert into public.resolution_events (resolution_id, actor_id, text) values (rid, (select auth.uid()), 'Archived');
  elsif new_status = 'submitted' then
    update public.resolutions set status = 'submitted', presented_at = null, published_at = null where id = rid;
    insert into public.resolution_events (resolution_id, actor_id, text) values (rid, (select auth.uid()), 'Moved back to submitted');
  else
    raise exception 'Unknown status.';
  end if;
end $$;

-- Close a session: carry over anything not presented, flag repeat carry-overs
create or replace function public.close_session_internal(sid uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s_title text; s_date date; s_status text;
  nxt_id uuid; nxt_title text; nxt_date date;
  r record; adm record;
  carried int := 0; flagged int := 0; stuck int := 0; msg text;
begin
  select title, session_date, status into s_title, s_date, s_status from public.sessions where id = sid for update;
  if s_title is null or s_status = 'held' then
    return jsonb_build_object('closed', 0, 'carried', 0, 'flagged', 0, 'stuck', 0, 'flagged_ids', '[]'::jsonb);
  end if;
  update public.sessions set status = 'held' where id = sid;
  select id, title, session_date into nxt_id, nxt_title, nxt_date from public.sessions
    where status = 'upcoming' and session_date > s_date order by session_date limit 1;

  for r in select res.id, res.number, res.title, res.carry_count, res.author_id, p.full_name, p.email
           from public.resolutions res join public.profiles p on p.id = res.author_id
           where res.session_id = sid and res.status = 'submitted' loop
    if nxt_id is null then stuck := stuck + 1; continue; end if;
    update public.resolutions set session_id = nxt_id, carry_count = carry_count + 1, agenda_position = null where id = r.id;
    carried := carried + 1;
    msg := 'Not presented at ' || s_title || '. Carried over to ' || nxt_title;
    if r.carry_count + 1 >= 2 then msg := msg || '. Flagged for follow-up'; end if;
    insert into public.resolution_events (resolution_id, actor_id, text) values (r.id, null, msg);
    insert into public.notifications (user_id, text, href) values (r.author_id, r.number || ' moved to ' || nxt_title, '#/resolution/' || r.id);
    insert into public.email_queue (to_user, to_email, subject, body, kind, dedupe_key) values (r.author_id, r.email,
      r.number || ' moved to ' || nxt_title,
      'Hi ' || r.full_name || ',' || chr(10) || chr(10) || r.number || ' "' || r.title || '" was not presented at ' || s_title ||
      ', so it has been carried over to ' || nxt_title || ' on ' || to_char(nxt_date, 'FMDay FMDD FMMonth') || '.',
      'carry', 'carry:' || r.id || ':' || sid) on conflict (dedupe_key) do nothing;
    if r.carry_count + 1 >= 2 then
      flagged := flagged + 1;
      for adm in select id, email from public.profiles where role = 'admin' and status = 'approved' loop
        insert into public.notifications (user_id, text, href) values (adm.id,
          'Flagged: ' || r.number || ' carried over ' || (r.carry_count + 1) || ' times', '#/resolution/' || r.id);
        insert into public.email_queue (to_user, to_email, subject, body, kind, dedupe_key) values (adm.id, adm.email,
          'Flagged: ' || r.number || ' carried over ' || (r.carry_count + 1) || ' times',
          r.number || ' "' || r.title || '" by ' || r.full_name || ' was not presented at ' || s_title || '.' || chr(10) || chr(10) ||
          'It has now been carried over ' || (r.carry_count + 1) || ' times and moves to the top of the agenda for ' || nxt_title || '. Please follow up with the author.',
          'flag', 'flag:' || r.id || ':' || sid || ':' || adm.id) on conflict (dedupe_key) do nothing;
      end loop;
    end if;
  end loop;
  return jsonb_build_object('closed', 1, 'carried', carried, 'flagged', flagged, 'stuck', stuck);
end $$;

create or replace function public.close_session(sid uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only the Communication Committee can do this.'; end if;
  return public.close_session_internal(sid);
end $$;

-- Nightly job: close past sessions, queue reminders 3 days, 1 day and on the day
create or replace function public.run_nightly_internal() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  today date := public.today_ph();
  s record; r record; res jsonb;
  closed int := 0; carried int := 0; flagged int := 0; stuck int := 0; reminders int := 0;
  d int; when_txt text; n int;
begin
  for s in select id from public.sessions where status = 'upcoming' and session_date < today order by session_date loop
    res := public.close_session_internal(s.id);
    closed := closed + (res->>'closed')::int; carried := carried + (res->>'carried')::int;
    flagged := flagged + (res->>'flagged')::int; stuck := stuck + (res->>'stuck')::int;
  end loop;

  for r in select res2.id, res2.number, res2.title, res2.file_path, res2.author_id, p.full_name, p.email,
                  se.id as sid, se.title as s_title, se.session_date
           from public.resolutions res2
           join public.sessions se on se.id = res2.session_id and se.status = 'upcoming'
           join public.profiles p on p.id = res2.author_id
           where res2.status = 'submitted' loop
    d := r.session_date - today;
    if d not in (3, 1, 0) then continue; end if;
    when_txt := case d when 0 then 'today' when 1 then 'tomorrow' else 'in 3 days' end;
    insert into public.email_queue (to_user, to_email, subject, body, kind, dedupe_key) values (r.author_id, r.email,
      'Reminder: ' || r.number || ' is due ' || when_txt,
      'Hi ' || r.full_name || ',' || chr(10) || chr(10) || r.number || ' "' || r.title || '" is on the agenda for ' || r.s_title || ' ' || when_txt ||
      ' (' || to_char(r.session_date, 'FMDay FMDD FMMonth') || ').' || chr(10) || chr(10) ||
      case when r.file_path is null then 'The file has not been uploaded yet. Upload the final PDF or Word file before the session.'
           else 'Your file is uploaded. Be ready to present it.' end,
      'reminder', 'reminder:' || r.id || ':' || r.sid || ':' || d) on conflict (dedupe_key) do nothing;
    get diagnostics n = row_count;
    if n > 0 then
      reminders := reminders + 1;
      insert into public.notifications (user_id, text, href) values (r.author_id,
        r.number || ' is due ' || when_txt || case when r.file_path is null then '. Upload the file' else '' end, '#/resolution/' || r.id);
    end if;
  end loop;
  return jsonb_build_object('closed', closed, 'carried', carried, 'flagged', flagged, 'stuck', stuck, 'reminders', reminders);
end $$;

create or replace function public.run_nightly() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only the Communication Committee can do this.'; end if;
  return public.run_nightly_internal();
end $$;

-- Committee: save the agenda order for a session
create or replace function public.save_agenda(sid uuid, ids uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only the Communication Committee can do this.'; end if;
  update public.resolutions set agenda_position = null where session_id = sid;
  update public.resolutions r set agenda_position = x.pos
    from unnest(ids) with ordinality as x(id, pos) where r.id = x.id and r.session_id = sid;
end $$;

-- Who may call what
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.resolutions_before_insert() from public, anon, authenticated;
revoke execute on function public.resolutions_after_insert() from public, anon, authenticated;
revoke execute on function public.resolutions_guard() from public, anon, authenticated;
revoke execute on function public.close_session_internal(uuid) from public, anon, authenticated;
revoke execute on function public.run_nightly_internal() from public, anon, authenticated;
revoke execute on function public.admin_set_member(uuid, text, text) from public, anon;
revoke execute on function public.set_resolution_status(uuid, text, text) from public, anon;
revoke execute on function public.close_session(uuid) from public, anon;
revoke execute on function public.run_nightly() from public, anon;
revoke execute on function public.save_agenda(uuid, uuid[]) from public, anon;
grant execute on function public.admin_set_member(uuid, text, text) to authenticated;
grant execute on function public.set_resolution_status(uuid, text, text) to authenticated;
grant execute on function public.close_session(uuid) to authenticated;
grant execute on function public.run_nightly() to authenticated;
grant execute on function public.save_agenda(uuid, uuid[]) to authenticated;
