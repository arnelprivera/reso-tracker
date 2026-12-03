-- Session-specific submission windows, Committee review, late tracking and scheduled notifications.
-- All times are stored as timestamptz and shown in Philippine time (Asia/Manila).

-- ---------- Sessions: a submission window per session ----------
alter table public.sessions
  add column if not exists description text,
  add column if not exists submissions_open_at timestamptz,          -- when submissions open (null = as soon as it is created)
  add column if not exists closed_at timestamptz,                    -- set when the Committee closes submissions by hand
  add column if not exists reminder_hours int[] not null default '{72,24,3}', -- reminders this many hours before the deadline
  add column if not exists announced_at timestamptz,                 -- bookkeeping for the scheduled job
  add column if not exists announced_closes_at timestamptz,
  add column if not exists close_notice_at timestamptz;
alter table public.sessions drop constraint if exists sessions_reminder_hours_check;
alter table public.sessions add constraint sessions_reminder_hours_check
  check (array_length(reminder_hours, 1) is null or (1 <= all (reminder_hours) and 720 >= all (reminder_hours)));
alter table public.sessions drop constraint if exists sessions_window_check;
alter table public.sessions add constraint sessions_window_check
  check (submissions_open_at is null or submission_deadline is null or submissions_open_at < submission_deadline);

create or replace function public.session_opens_at(s public.sessions) returns timestamptz
language sql stable set search_path = '' as $$
  select coalesce(s.submissions_open_at, s.created_at);
$$;
-- Closes at the deadline (or the session start if no deadline), or earlier if the Committee closed it by hand
create or replace function public.session_closes_at(s public.sessions) returns timestamptz
language sql stable set search_path = '' as $$
  select least(s.closed_at, coalesce(s.submission_deadline, (s.session_date + s.session_time) at time zone 'Asia/Manila'));
$$;

-- The old "announce on insert" trigger is replaced by the scheduled job below (it respects the opening time)
drop trigger if exists sessions_announce on public.sessions;
drop function if exists public.sessions_announce();

-- ---------- Resolutions: review by the Committee, file timing ----------
alter table public.resolutions
  add column if not exists review_status text not null default 'pending',
  add column if not exists review_note text,
  add column if not exists reviewed_at timestamptz,
  add column if not exists file_uploaded_at timestamptz;
alter table public.resolutions drop constraint if exists resolutions_review_status_check;
alter table public.resolutions add constraint resolutions_review_status_check check (review_status in ('pending', 'approved', 'rejected'));
alter table public.resolutions drop constraint if exists resolutions_status_check;
alter table public.resolutions add constraint resolutions_status_check check (status in ('submitted', 'rejected', 'presented', 'published', 'archived'));
grant select (review_status, review_note, reviewed_at, file_uploaded_at) on public.resolutions to anon, authenticated;
update public.resolutions set review_status = 'approved', reviewed_at = coalesce(reviewed_at, presented_at, now()) where status <> 'submitted' and review_status = 'pending';
update public.resolutions set file_uploaded_at = submitted_at where file_path is not null and file_uploaded_at is null;

-- Email log: keep the reason a send failed
alter table public.email_queue add column if not exists error text, add column if not exists attempts int not null default 0;

-- New resolutions go to a session whose submissions are open now. Enforced here, not just in the browser.
create or replace function public.resolutions_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  yr text := to_char(public.today_ph(), 'YYYY');
  n int; chosen uuid := new.session_id; nxt record;
begin
  new.author_id := coalesce((select auth.uid()), new.author_id);
  new.status := 'submitted';
  new.review_status := 'pending'; new.review_note := null; new.reviewed_at := null;
  new.carry_count := 0;
  new.agenda_position := null;
  new.presented_at := null;
  new.published_at := null;
  new.submitted_at := now();
  new.file_uploaded_at := case when new.file_path is not null then now() end;
  if new.summary_status = 'approved' then new.summary_status := 'draft'; end if;
  select s.id into new.session_id from public.sessions s
    where s.status = 'upcoming' and public.session_opens_at(s) <= now() and public.session_closes_at(s) > now()
      and (chosen is null or s.id = chosen)
    order by s.session_date limit 1;
  if new.session_id is null then
    select s.title, public.session_opens_at(s) as opens into nxt from public.sessions s
      where s.status = 'upcoming' and public.session_opens_at(s) > now() and public.session_closes_at(s) > now()
      order by public.session_opens_at(s) limit 1;
    if nxt.title is not null then
      raise exception 'Submissions are closed. Submissions for % open on %.', nxt.title,
        to_char(nxt.opens at time zone 'Asia/Manila', 'FMDay FMDD FMMonth, FMHH12:MI AM');
    end if;
    raise exception 'Submissions are closed. The submission period has ended.';
  end if;
  perform pg_advisory_xact_lock(hashtext('resolution_number'));
  select coalesce(max(split_part(r.number, '-', 3)::int), 0) + 1 into n
    from public.resolutions r where r.number like 'RES-' || yr || '-%';
  new.number := 'RES-' || yr || '-' || lpad(n::text, 3, '0');
  return new;
end $$;
revoke execute on function public.resolutions_before_insert() from public, anon, authenticated;

-- Confirm receipt to the author by email
create or replace function public.resolutions_after_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare au record; s record;
begin
  select full_name, email into au from public.profiles where id = new.author_id;
  select se.title, public.session_closes_at(se) as closes into s from public.sessions se where se.id = new.session_id;
  insert into public.resolution_events (resolution_id, actor_id, text)
  values (new.id, new.author_id, case when new.file_path is null then 'Submitted without a file. File to follow' else 'Submitted with file' end);
  insert into public.notifications (user_id, text, href)
  select p.id, coalesce(au.full_name, 'A member') || ' submitted ' || new.number || ' ' || new.title, '#/resolution/' || new.id
  from public.profiles p where p.role = 'admin' and p.status = 'approved' and p.id <> new.author_id;
  if au.email is not null then
    insert into public.email_queue (to_user, to_email, subject, body, kind, dedupe_key) values (new.author_id, au.email,
      'Received: ' || new.number || ' ' || new.title,
      'Hi ' || au.full_name || ',' || chr(10) || chr(10) || 'Your resolution ' || new.number || ' "' || new.title || '" was received for ' || s.title || '.' || chr(10) || chr(10) ||
      case when new.file_path is null
        then 'You submitted it without a file. Upload the final PDF or Word file before submissions close on ' || to_char(s.closes at time zone 'Asia/Manila', 'FMDay FMDD FMMonth, FMHH12:MI AM') || ', or it will be marked late.'
        else 'Your file is attached. The Communication Committee will review it and you will get an email with their decision.' end,
      'received', 'received:' || new.id) on conflict (dedupe_key) do nothing;
  end if;
  return new;
end $$;
revoke execute on function public.resolutions_after_insert() from public, anon, authenticated;

-- Record when the file was uploaded (used to mark late files). Runs before the guard and can't be faked.
create or replace function public.resolutions_stamp_file() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.file_uploaded_at := case when new.file_path is null then null
                               when new.file_path is distinct from old.file_path then now()
                               else old.file_uploaded_at end;
  return new;
end $$;
revoke execute on function public.resolutions_stamp_file() from public, anon, authenticated;
drop trigger if exists resolutions_stamp_file on public.resolutions;
create trigger resolutions_stamp_file before update on public.resolutions
  for each row execute function public.resolutions_stamp_file();

-- Authors can't change review fields
create or replace function public.resolutions_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null or public.is_admin() then return new; end if;
  if new.status is distinct from old.status or new.carry_count is distinct from old.carry_count
     or new.session_id is distinct from old.session_id or new.number is distinct from old.number
     or new.author_id is distinct from old.author_id or new.agenda_position is distinct from old.agenda_position
     or new.presented_at is distinct from old.presented_at or new.published_at is distinct from old.published_at
     or new.review_status is distinct from old.review_status or new.review_note is distinct from old.review_note
     or new.reviewed_at is distinct from old.reviewed_at
     or (new.summary_status = 'approved' and old.summary_status is distinct from 'approved') then
    raise exception 'Only the Communication Committee can change that.';
  end if;
  return new;
end $$;
revoke execute on function public.resolutions_guard() from public, anon, authenticated;

-- ---------- Committee review: approve, reject (with a reason) or set back to pending ----------
create or replace function public.review_resolution(rid uuid, decision text, note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  if not public.is_admin() then raise exception 'Only the Communication Committee can do this.'; end if;
  if decision not in ('approved', 'rejected', 'pending') then raise exception 'Unknown decision.'; end if;
  select res.*, p.full_name, p.email into r from public.resolutions res join public.profiles p on p.id = res.author_id where res.id = rid for update of res;
  if not found then raise exception 'Resolution not found.'; end if;
  if r.status not in ('submitted', 'rejected') then raise exception 'Only resolutions that haven''t been presented can be reviewed.'; end if;
  if decision = 'rejected' and coalesce(trim(note), '') = '' then raise exception 'Add a reason so the author knows what to fix.'; end if;
  update public.resolutions set review_status = decision,
    review_note = case when decision = 'pending' then null else nullif(trim(note), '') end,
    reviewed_at = case when decision = 'pending' then null else now() end,
    status = case when decision = 'rejected' then 'rejected' else 'submitted' end
  where id = rid;
  insert into public.resolution_events (resolution_id, actor_id, text) values (rid, (select auth.uid()),
    case decision when 'approved' then 'Approved by the Communication Committee'
                  when 'rejected' then 'Rejected: ' || trim(note) else 'Review reopened' end);
  if decision <> 'pending' then
    insert into public.notifications (user_id, text, href) values (r.author_id,
      r.number || case when decision = 'approved' then ' was approved' else ' was rejected. See the reason' end, '#/resolution/' || rid);
    insert into public.email_queue (to_user, to_email, subject, body, kind, dedupe_key) values (r.author_id, r.email,
      case when decision = 'approved' then 'Approved: ' else 'Rejected: ' end || r.number || ' ' || r.title,
      'Hi ' || r.full_name || ',' || chr(10) || chr(10) ||
      case when decision = 'approved'
        then 'The Communication Committee approved ' || r.number || ' "' || r.title || '". It stays on the agenda for the session.'
        else 'The Communication Committee rejected ' || r.number || ' "' || r.title || '".' || chr(10) || chr(10) || 'Reason: ' || trim(note) || chr(10) || chr(10) ||
             'You can submit a corrected resolution while submissions are open.' end ||
      case when nullif(trim(note), '') is not null and decision = 'approved' then chr(10) || chr(10) || 'Note: ' || trim(note) else '' end,
      'review', 'review:' || rid || ':' || decision || ':' || extract(epoch from now())::bigint) on conflict (dedupe_key) do nothing;
  end if;
end $$;
revoke execute on function public.review_resolution(uuid, text, text) from public, anon;
grant execute on function public.review_resolution(uuid, text, text) to authenticated;

-- ---------- Scheduled job (every 5 minutes): open announcements, reminders, close notices ----------
create or replace function public.run_submission_jobs() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s record; m record; due int; n int; mine int;
  opened int := 0; reminded int := 0; closed int := 0;
  closes_txt text; when_txt text; ep bigint;
begin
  for s in select se.*, public.session_opens_at(se) as opens, public.session_closes_at(se) as closes
           from public.sessions se where se.status = 'upcoming' order by se.session_date loop
    closes_txt := to_char(s.closes at time zone 'Asia/Manila', 'FMDay FMDD FMMonth, FMHH12:MI AM');
    ep := extract(epoch from s.closes)::bigint;

    if s.opens <= now() and s.closes > now() then
      -- Announce the opening, or a changed deadline, to every approved member
      if s.announced_at is null or s.announced_closes_at is distinct from s.closes then
        for m in select id, email, full_name from public.profiles where status = 'approved' loop
          insert into public.email_queue (to_user, to_email, subject, body, kind, dedupe_key) values (m.id, m.email,
            case when s.announced_at is null then 'Submissions open: ' else 'Deadline changed: ' end || s.title,
            'Hi ' || m.full_name || ',' || chr(10) || chr(10) ||
            'Submissions for ' || s.title || ' (' || to_char(s.session_date, 'FMDay FMDD FMMonth') || ') are open until ' || closes_txt || ' (Philippine time).' ||
            coalesce(chr(10) || chr(10) || nullif(trim(s.description), ''), '') || chr(10) || chr(10) ||
            'Submit your resolution in the council portal before then. Submissions close automatically at the deadline.',
            'open', 'open:' || s.id || ':' || m.id || ':' || ep) on conflict (dedupe_key) do nothing;
          get diagnostics n = row_count;
          if n > 0 then
            opened := opened + 1;
            insert into public.notifications (user_id, text, href) values (m.id,
              case when s.announced_at is null then 'Submissions for ' || s.title || ' are open until ' else 'New deadline for ' || s.title || ': ' end || closes_txt, '#/submit');
          end if;
        end loop;
        update public.sessions set announced_at = coalesce(announced_at, now()), announced_closes_at = s.closes, close_notice_at = null where id = s.id;
        continue; -- reminders start on the next run
      end if;

      -- Deadline reminder: the closest reminder time that has been reached, only to authors who haven't submitted
      select min(x) into due from unnest(s.reminder_hours) x where now() >= s.closes - make_interval(hours => x);
      if due is not null and s.closes - make_interval(hours => due) > s.announced_at then
        when_txt := case when due >= 48 and due % 24 = 0 then 'in ' || (due / 24) || ' days'
                         when due = 24 then 'in 1 day' when due = 1 then 'in 1 hour' else 'in ' || due || ' hours' end;
        for m in select p.id, p.email, p.full_name from public.profiles p
                 where p.status = 'approved' and p.role in ('senator', 'governor')
                   and not exists (select 1 from public.resolutions r where r.session_id = s.id and r.author_id = p.id and r.status <> 'rejected') loop
          insert into public.email_queue (to_user, to_email, subject, body, kind, dedupe_key) values (m.id, m.email,
            'Reminder: submissions for ' || s.title || ' close ' || when_txt,
            'Hi ' || m.full_name || ',' || chr(10) || chr(10) ||
            'Submissions for ' || s.title || ' close ' || when_txt || ', on ' || closes_txt || ' (Philippine time).' || chr(10) || chr(10) ||
            'You haven''t submitted a resolution for this session yet. Submit it in the council portal before the deadline. After that, the submission form closes.',
            'deadline', 'remind:' || s.id || ':' || m.id || ':' || due || ':' || ep) on conflict (dedupe_key) do nothing;
          get diagnostics n = row_count;
          if n > 0 then
            reminded := reminded + 1;
            insert into public.notifications (user_id, text, href) values (m.id, 'Submissions for ' || s.title || ' close ' || when_txt, '#/submit');
          end if;
        end loop;
      end if;

    elsif s.closes <= now() and s.announced_at is not null and s.close_notice_at is null then
      -- Final notice once the period has closed
      for m in select id, email, full_name, role from public.profiles where status = 'approved' loop
        select count(*) into mine from public.resolutions r where r.session_id = s.id and r.author_id = m.id and r.status <> 'rejected';
        insert into public.email_queue (to_user, to_email, subject, body, kind, dedupe_key) values (m.id, m.email,
          'Submissions closed: ' || s.title,
          'Hi ' || m.full_name || ',' || chr(10) || chr(10) ||
          'The submission period for ' || s.title || ' (' || to_char(s.session_date, 'FMDay FMDD FMMonth') || ') officially closed on ' || closes_txt || '.' || chr(10) || chr(10) ||
          case when mine > 0 then 'You submitted ' || mine || ' resolution' || case when mine > 1 then 's' else '' end || ' for this session. You can follow its status in the council portal.'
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

-- Committee closes submissions by hand (before the deadline) or reopens them
create or replace function public.set_submissions_closed(sid uuid, make_closed boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only the Communication Committee can do this.'; end if;
  update public.sessions set closed_at = case when make_closed then now() else null end,
    -- reopening announces the deadline again and allows a new close notice later
    announced_closes_at = case when make_closed then announced_closes_at else null end,
    close_notice_at = case when make_closed then close_notice_at else null end
  where id = sid and status = 'upcoming';
  if not found then raise exception 'That session is already held.'; end if;
  perform public.run_submission_jobs(); -- send the close notice (or reopening notice) right away
end $$;
revoke execute on function public.set_submissions_closed(uuid, boolean) from public, anon;
grant execute on function public.set_submissions_closed(uuid, boolean) to authenticated;

-- Nightly job: close past sessions and remind authors on the agenda (deadline reminders moved to run_submission_jobs)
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
      'Reminder: ' || r.number || ' is on the agenda ' || when_txt,
      'Hi ' || r.full_name || ',' || chr(10) || chr(10) || r.number || ' "' || r.title || '" is on the agenda for ' || r.s_title || ' ' || when_txt ||
      ' (' || to_char(r.session_date, 'FMDay FMDD FMMonth') || ').' || chr(10) || chr(10) ||
      case when r.file_path is null then 'The file has not been uploaded yet. Upload the final PDF or Word file before the session.'
           else 'Your file is uploaded. Be ready to present it.' end,
      'reminder', 'reminder:' || r.id || ':' || r.sid || ':' || d) on conflict (dedupe_key) do nothing;
    get diagnostics n = row_count;
    if n > 0 then
      reminders := reminders + 1;
      insert into public.notifications (user_id, text, href) values (r.author_id,
        r.number || ' is on the agenda ' || when_txt || case when r.file_path is null then '. Upload the file' else '' end, '#/resolution/' || r.id);
    end if;
  end loop;
  return jsonb_build_object('closed', closed, 'carried', carried, 'flagged', flagged, 'stuck', stuck, 'reminders', reminders);
end $$;
revoke execute on function public.run_nightly_internal() from public, anon, authenticated;

-- Run the submission job every 5 minutes, even when nobody is logged in
select cron.unschedule('reso-submission-jobs') where exists (select 1 from cron.job where jobname = 'reso-submission-jobs');
select cron.schedule('reso-submission-jobs', '*/5 * * * *', 'select public.run_submission_jobs()');

-- Committee can run the job right away (e.g. right after creating a session) instead of waiting up to 5 minutes
create or replace function public.run_submission_jobs_now() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only the Communication Committee can do this.'; end if;
  return public.run_submission_jobs();
end $$;
revoke execute on function public.run_submission_jobs_now() from public, anon;
grant execute on function public.run_submission_jobs_now() to authenticated;
