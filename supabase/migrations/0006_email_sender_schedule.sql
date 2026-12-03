create extension if not exists pg_net;

-- Random secret only the cron job and the send-emails function know
select vault.create_secret(encode(extensions.gen_random_bytes(24), 'hex'), 'cron_secret', 'Lets the cron job call the send-emails function')
where not exists (select 1 from vault.secrets where name = 'cron_secret');

create or replace function public.check_cron_secret(s text)
returns boolean language sql security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'cron_secret' and decrypted_secret = s and s <> '');
$$;
revoke execute on function public.check_cron_secret(text) from public, anon, authenticated;
grant execute on function public.check_cron_secret(text) to service_role;

-- Send queued emails every 10 minutes
select cron.schedule('reso-send-emails', '*/10 * * * *', $$
  select net.http_post(
    url := 'https://sffbtkxrlgowvumfmmhw.supabase.co/functions/v1/send-emails',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
$$);
