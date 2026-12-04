-- The agenda page reads like the Committee's announcement:
-- greeting, What, Where, When, Order of Business, the agenda items (with sub-items), and a note.
alter table public.sessions
  add column if not exists agenda_what text check (agenda_what is null or length(agenda_what) <= 500),
  add column if not exists agenda_where text check (agenda_where is null or length(agenda_where) <= 300),
  add column if not exists agenda_note text check (agenda_note is null or length(agenda_note) <= 2000),
  add column if not exists agenda_greeting text check (agenda_greeting is null or length(agenda_greeting) <= 200),
  add column if not exists agenda_when text check (agenda_when is null or length(agenda_when) <= 200),
  add column if not exists agenda_order text check (agenda_order is null or length(agenda_order) <= 2000);
