-- Emails go out right after they are queued instead of waiting for the next sender run.

-- Call the send-emails Edge Function (same as the cron job does)
create or replace function public.kick_email_sender() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform net.http_post(
    url := 'https://sffbtkxrlgowvumfmmhw.supabase.co/functions/v1/send-emails',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 60000);
end $$;
revoke execute on function public.kick_email_sender() from public, anon, authenticated;

-- One kick per transaction that queues email, not one per email
create or replace function public.email_queue_kick() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('reso.kicked', true), '') <> '1' then
    perform set_config('reso.kicked', '1', true);
    perform public.kick_email_sender();
  end if;
  return null;
end $$;
revoke execute on function public.email_queue_kick() from public, anon, authenticated;
drop trigger if exists email_queue_kick on public.email_queue;
create trigger email_queue_kick after insert on public.email_queue
  for each statement execute function public.email_queue_kick();

-- Senders claim emails atomically, so two overlapping runs never send the same email twice
alter table public.email_queue drop constraint if exists email_queue_status_check;
alter table public.email_queue add constraint email_queue_status_check check (status in ('queued', 'sending', 'sent', 'failed'));
alter table public.email_queue add column if not exists claimed_at timestamptz;
create or replace function public.claim_emails(n int) returns setof public.email_queue
language sql security definer set search_path = '' as $$
  update public.email_queue q set status = 'sending', claimed_at = now()
  where q.id in (
    select id from public.email_queue
    where status = 'queued' or (status = 'sending' and claimed_at < now() - interval '10 minutes')
    order by created_at limit n for update skip locked)
  returning q.*;
$$;
revoke execute on function public.claim_emails(int) from public, anon, authenticated;
grant execute on function public.claim_emails(int) to service_role;

-- Fallback runs: submission job every 2 minutes, sender every 2 minutes (a minute after)
select cron.unschedule('reso-submission-jobs') where exists (select 1 from cron.job where jobname = 'reso-submission-jobs');
select cron.schedule('reso-submission-jobs', '*/2 * * * *', 'select public.run_submission_jobs()');
select cron.unschedule('reso-send-emails') where exists (select 1 from cron.job where jobname = 'reso-send-emails');
select cron.schedule('reso-send-emails', '1-59/2 * * * *', 'select public.kick_email_sender()');
