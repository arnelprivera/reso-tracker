# Student Legislature resolution tracker

Replaces the Google Drive reminders. Two parts:

- **Public website** (`/`, `/resolutions.html`, `/resolution.html`): anyone can read published resolutions, see the legislative members and the next session. No account.
- **Council portal** (`/portal/`): senators and the Governor create their own accounts. The Communication Committee approves them, runs sessions, marks resolutions presented and publishes them.

Built with plain HTML, CSS and JavaScript (no build step), Supabase for the database, login and file storage, and Vercel for hosting.

## How it works

1. A senator or the Governor submits a resolution (PDF or Word, up to 20 MB) for a session while its submission period is open. The Communication Committee writes each session's agenda by hand, item by item.
2. Reminders are queued 3 days before, 1 day before and on the session day.
3. The Communication Committee marks it presented, edits the drafted summary and publishes it to the public website.
4. Every night at 12:05 a.m. (Manila) a Supabase cron job closes past sessions. Anything not presented moves to the next session. After 2 carry-overs it's flagged.

## Run it locally

```powershell
node server.js
```

Open http://localhost:5173 (public website) and http://localhost:5173/portal/ (council portal).

## One-time Supabase setup

The database, storage bucket and nightly job are already created (SQL is in `supabase/migrations`). In the Supabase dashboard:

1. **Authentication > Sign In / Providers > Email**: turn off **Confirm email**, or set up custom SMTP (Gmail, port 465) first. Supabase's built-in email only sends to your own team, so sign-ups from senators would never get the link. Accounts still need Committee approval either way.
2. **Authentication > URL Configuration**: set **Site URL** to your Vercel address, and add `https://YOUR-SITE.vercel.app/portal/` and `http://localhost:5173/portal/` to **Redirect URLs**.

### Make the first Communication Committee account

Nobody can sign up as Committee. Sign up in the portal yourself, then run this in the Supabase SQL editor:

```sql
update public.profiles set role = 'admin', status = 'approved' where email = 'you@example.com';
```

After that, you approve everyone else, and can make other members Committee from **Members**.

## Deploy

Import the GitHub repository at vercel.com (framework preset: Other, no build command, output directory: root). Every push to `main` redeploys.

## API keys (Gemini and Gmail)

The code that uses them is in `supabase/functions/` and is already deployed to Supabase:

| Folder | What it does | Runs |
|---|---|---|
| `ai-summary` | Reads a submitted PDF with Google Gemini and drafts a summary, tags and category | Right after a submit or file upload, or from **Redraft with AI** |
| `send-emails` | Sends the queued reminder emails from the council Gmail (port 465) | Every 10 minutes (Supabase cron) |

**Never put keys in this repository.** Add them in the Supabase dashboard, **Edge Functions > Secrets**:

| Name | Value |
|---|---|
| `GEMINI_API_KEY` | From https://aistudio.google.com/apikey (free tier) |
| `GMAIL_USER` | The council Gmail address |
| `GMAIL_APP_PASSWORD` | A Google app password: Google Account > Security > 2-Step Verification (turn on) > App passwords |

Without the keys nothing breaks: summaries are drafted in the browser instead, and emails wait in **Email outbox** while members still get portal notifications.

To change a function, edit it here and redeploy with the Supabase CLI: `npx supabase functions deploy ai-summary --project-ref sffbtkxrlgowvumfmmhw`.

## Not turned on yet

- **Password reset** needs custom SMTP in Supabase Auth.
