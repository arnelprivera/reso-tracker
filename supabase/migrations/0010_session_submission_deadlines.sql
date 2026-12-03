-- Each session has its own submission window. The Communication Committee sets the deadline;
-- submissions for that session close automatically when it passes, and every approved member
-- is emailed (through the email_queue and the send-emails function) when it opens and before it closes.
alter table public.sessions add column if not exists submission_deadline timestamptz;

-- When submissions close: the deadline, or the start of the session if none was set
create or replace function public.session_closes_at(s public.sessions) returns timestamptz
language sql stable set search_path = '' as $$
  select coalesce(s.submission_deadline, (s.session_date + s.session_time) at time zone 'Asia/Manila');
$$;

-- New resolutions go to a session whose submissions are still open (the one chosen, or the earliest)
create or replace function public.resolutions_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  yr text := to_char(public.today_ph(), 'YYYY');
  n int; chosen uuid := new.session_id;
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
    where s.status = 'upcoming' and public.session_closes_at(s) > now() and (chosen is null or s.id = chosen)
    order by s.session_date limit 1;
  if new.session_id is null then
    if chosen is not null then raise exception 'Submissions for that session are closed.'; end if;
    raise exception 'Submissions are closed. The Communication Committee hasn''t opened the next session yet.';
  end if;
  perform pg_advisory_xact_lock(hashtext('resolution_number'));
  select coalesce(max(split_part(r.number, '-', 3)::int), 0) + 1 into n
    from public.resolutions r where r.number like 'RES-' || yr || '-%';
  new.number := 'RES-' || yr || '-' || lpad(n::text, 3, '0');
  return new;
end $$;
revoke execute on function public.resolutions_before_insert() from public, anon, authenticated;

-- Tell every approved member (portal + Gmail) when a session opens for submissions or its deadline changes
create or replace function public.sessions_announce() returns trigger
language plpgsql security definer set search_path = '' as $$
declare closes timestamptz; m record; txt text;
begin
  if new.status <> 'upcoming' then return new; end if;
  if tg_op = 'UPDATE' and new.submission_deadline is not distinct from old.submission_deadline
     and new.session_date = old.session_date and new.session_time = old.session_time then return new; end if;
  closes := public.session_closes_at(new);
  if closes <= now() then return new; end if;
  txt := 'Submissions for ' || new.title || ' (' || to_char(new.session_date, 'FMDay FMDD FMMonth') || ') are open until '
         || to_char(closes at time zone 'Asia/Manila', 'FMDay FMDD FMMonth, FMHH12:MI AM') || '.';
  for m in select id, email, full_name from public.profiles where status = 'approved' loop
    insert into public.notifications (user_id, text, href) values (m.id, txt, '#/submit');
    insert into public.email_queue (to_user, to_email, subject, body, kind, dedupe_key) values (m.id, m.email,
      (case when tg_op = 'INSERT' then 'Submissions open: ' else 'Deadline updated: ' end) || new.title,
      'Hi ' || m.full_name || ',' || chr(10) || chr(10) || txt || chr(10) || chr(10) ||
      'Submit your resolution in the council portal before then. After the deadline, submissions for this session close automatically.',
      'open', 'open:' || new.id || ':' || m.id || ':' || extract(epoch from closes)::bigint) on conflict (dedupe_key) do nothing;
  end loop;
  return new;
end $$;
revoke execute on function public.sessions_announce() from public, anon, authenticated;
drop trigger if exists sessions_announce on public.sessions;
create trigger sessions_announce after insert or update on public.sessions
  for each row execute function public.sessions_announce();

-- Nightly job: also remind every approved member 3 days, 1 day and on the day a submission deadline closes
create or replace function public.run_nightly_internal() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  today date := public.today_ph();
  s record; r record; m record; res jsonb;
  closed int := 0; carried int := 0; flagged int := 0; stuck int := 0; reminders int := 0;
  d int; when_txt text; n int; mine int;
begin
  for s in select id from public.sessions where status = 'upcoming' and session_date < today order by session_date loop
    res := public.close_session_internal(s.id);
    closed := closed + (res->>'closed')::int; carried := carried + (res->>'carried')::int;
    flagged := flagged + (res->>'flagged')::int; stuck := stuck + (res->>'stuck')::int;
  end loop;

  -- Submission deadline reminders to every approved member
  for s in select se.id, se.title, se.session_date, public.session_closes_at(se) as closes
           from public.sessions se where se.status = 'upcoming' and public.session_closes_at(se) > now() loop
    d := (s.closes at time zone 'Asia/Manila')::date - today;
    if d not in (3, 1, 0) then continue; end if;
    when_txt := case d when 0 then 'today' when 1 then 'tomorrow' else 'in 3 days' end;
    for m in select id, email, full_name from public.profiles where status = 'approved' loop
      select count(*) into mine from public.resolutions where session_id = s.id and author_id = m.id;
      insert into public.email_queue (to_user, to_email, subject, body, kind, dedupe_key) values (m.id, m.email,
        'Reminder: submissions for ' || s.title || ' close ' || when_txt,
        'Hi ' || m.full_name || ',' || chr(10) || chr(10) || 'Submissions for ' || s.title || ' (' || to_char(s.session_date, 'FMDay FMDD FMMonth') ||
        ') close ' || when_txt || ' at ' || to_char(s.closes at time zone 'Asia/Manila', 'FMHH12:MI AM, FMDay FMDD FMMonth') || '.' || chr(10) || chr(10) ||
        case when mine > 0 then 'You have submitted ' || mine || ' resolution' || case when mine > 1 then 's' else '' end || ' for this session. Make sure the final file is uploaded.'
             else 'You haven''t submitted a resolution for this session yet. Submit it in the council portal before the deadline.' end,
        'deadline', 'deadline:' || s.id || ':' || m.id || ':' || d) on conflict (dedupe_key) do nothing;
      get diagnostics n = row_count;
      if n > 0 then
        reminders := reminders + 1;
        insert into public.notifications (user_id, text, href) values (m.id,
          'Submissions for ' || s.title || ' close ' || when_txt, '#/submit');
      end if;
    end loop;
  end loop;

  -- Session-day reminders for authors of resolutions on the agenda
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
revoke execute on function public.run_nightly_internal() from public, anon, authenticated;
