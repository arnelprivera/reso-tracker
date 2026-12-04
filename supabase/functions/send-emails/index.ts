// Sends queued emails (reminders, carry-overs, flags) from the council Gmail account.
// It runs right after emails are queued, and a Supabase cron job calls it every 2 minutes as a fallback. Gmail is reached on port 465 (SSL),
// because Supabase Edge Functions block ports 25 and 587.
// Until the Gmail secrets are set it does nothing, and emails wait in the queue.
// Every email is logged in email_queue: status sent / queued / failed, attempts and the last error.
//
// Secrets needed (Supabase dashboard > Edge Functions > Secrets):
//   GMAIL_USER          the council Gmail address, e.g. council@gmail.com
//   GMAIL_APP_PASSWORD  a 16-character Google app password (not the normal password)
import { createClient } from 'npm:@supabase/supabase-js@2';
import nodemailer from 'npm:nodemailer@6';

const BATCH = 20;
const SITE = 'https://reso-tracker.vercel.app';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  // Only the cron job knows this secret (kept in the database vault)
  const { data: okCaller } = await admin.rpc('check_cron_secret', { s: req.headers.get('x-cron-secret') ?? '' });
  if (!okCaller) return json({ ok: false, reason: 'Not allowed' }, 401);

  const user = Deno.env.get('GMAIL_USER');
  const pass = Deno.env.get('GMAIL_APP_PASSWORD');
  if (!user || !pass) return json({ ok: false, reason: 'Gmail secrets are not set; emails stay queued' });

  // Claim a batch atomically so overlapping runs never send the same email twice
  const { data: queue, error } = await admin.rpc('claim_emails', { n: BATCH });
  if (error) return json({ ok: false, reason: error.message }, 500);
  if (!queue?.length) return json({ ok: true, sent: 0 });

  const mail = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass } });
  let sent = 0; let failed = 0;
  for (const m of queue as { id: number; to_email: string; subject: string; body: string; attempts: number }[]) {
    try {
      await mail.sendMail({
        from: `Student Legislative <${user}>`,
        to: m.to_email,
        subject: m.subject,
        text: `${m.body}\n\nOpen the council portal: ${SITE}/portal/`,
      });
      await admin.from('email_queue').update({ status: 'sent', sent_at: new Date().toISOString(), attempts: (m.attempts ?? 0) + 1, error: null }).eq('id', m.id);
      sent++;
    } catch (e) {
      // Log why it failed; retry on the next runs, give up after 3 tries
      const attempts = (m.attempts ?? 0) + 1;
      const reason = String((e as Error)?.message ?? e).slice(0, 500);
      await admin.from('email_queue').update({ status: attempts >= 3 ? 'failed' : 'queued', attempts, error: reason }).eq('id', m.id);
      failed++;
    }
  }
  return json({ ok: true, sent, failed });
});
