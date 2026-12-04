-- A session and its submission period are set up separately.
-- A session has no submission period until the Committee sets one (opening time + deadline),
-- so nothing can be submitted for it before then.
create or replace function public.session_opens_at(s public.sessions) returns timestamptz
language sql stable set search_path = '' as $$
  select s.submissions_open_at;
$$;
