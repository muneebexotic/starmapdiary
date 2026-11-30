# Star Map Diary

A private diary that draws itself as a night sky. Every entry becomes a star, placed along a
spiral by the time you wrote it, and nights written in a row are joined into a gold
constellation. It runs at [starmapdiary.muscodes.com](https://starmapdiary.muscodes.com).

The frontend is plain HTML, CSS and ES modules with three.js for the sky. There's no build
step: what's in `public/` is what gets served. Behind it sits a small Express API that talks
to Supabase for accounts and storage. Vercel hosts it, and cron-job.org pokes the reminder job
every fifteen minutes.

## Running it locally

You need Node 20 or newer and a Supabase project.

```bash
npm install
```

```bash
cp .env.example .env
```

Fill in `.env` (the comments in it say what each value is for), then:

```bash
npm run dev
```

Open http://localhost:3000. `npm start` does the same without restarting on file changes.

To get some history to look at, sign up through the app, then:

```bash
SEED_EMAIL=you@example.com SEED_PASSWORD=yourpassword npm run seed
```

That adds about three months of sample entries to that account. It writes straight to the
database with the service-role key, because the API won't accept back-dated entries.

## Setting up Supabase

1. Run `supabase/schema.sql` in the SQL editor. It's written to be re-run, so do it again after
   pulling changes to it. The latest version updates stored reminder schedules to the current
   three-a-day one.
2. Under **Authentication → URL Configuration**, set the Site URL to the app's address, and add
   the same address to **Redirect URLs**. Confirmation and password-reset links land on
   `PUBLIC_SITE_URL`, and Supabase silently ignores a redirect that isn't on that list. That's
   the usual reason a link opens `localhost:3000` in production.
3. Set up custom SMTP before anyone real signs up. The built-in mailer only delivers to members
   of your Supabase team and only sends a couple of messages an hour. Set the
   per-user minimum interval to 60 seconds to match the "Send it again" countdown in the app.
4. The default **Confirm signup** and **Reset password** email templates work as they are.
   If you've edited them, keep `{{ .ConfirmationURL }}` as the link.

If you want an AI tool to see the database, `supabase/mcp-config.example.json` is a starting
config for the Supabase MCP server. It needs `SUPABASE_ACCESS_TOKEN`; the app itself doesn't.

## Accounts

Sign-up, sign-in and password reset all go through `/api/auth/*`. The server holds no session
of its own; the browser keeps the access and refresh tokens and renews quietly when the access
token expires.

- **Sign up** sends a confirmation link. Opening it signs you straight in. The response is the
  same whether or not the address already has an account, so the form can't be used to find
  out who's registered.
- **Sign in** with an unconfirmed address shows the "check your email" screen again, with a
  resend button, rather than a wrong-password error.
- **Forgot password** mails a reset link (again, the same answer for any address). The link
  opens a "Choose a new password" screen; nothing is stored in the browser until the new
  password is saved, then you're signed in.
- **Sign out** ends the session at Supabase too, and removes this browser's reminder
  subscription so a shared device doesn't keep getting someone else's notifications.
- If the server can't be reached, you stay signed in and the app retries. Only a refused
  refresh token signs you out.

## Reminders

Reminders are web push notifications, switched on from the log. Someone who hasn't written
gets three a day, at 1 PM, 7 PM and 10 PM in their own timezone. Writing anything stops the
rest for that day, and clears any reminder still sitting in the notification tray. Each one
replaces the last in the tray rather than stacking up, but still buzzes, and the wording
changes through the day ("Nothing written today yet...", "Today's star is still waiting...",
"Last call for today's star...").

The times are the same for everyone. To change them, set `REMINDER_TIMES` to a comma-separated
list of 24-hour times, for example `REMINDER_TIMES=12:00,18:00,21:30`, and redeploy. Keep the
slots at least two hours apart, because each one is only sent within 90 minutes of its time.

You need a VAPID key pair once:

```bash
npx web-push generate-vapid-keys
```

Put both halves in the environment and keep them. Changing them breaks every existing
subscription until that browser visits the site again.

The job that sends them is `POST /api/cron/reminders-dispatch`. On Vercel's Hobby plan cron
only runs daily, so it's triggered from [cron-job.org](https://cron-job.org) instead:

- URL: `https://starmapdiary.muscodes.com/api/cron/reminders-dispatch`
- Method: `POST`
- Header: `Authorization: Bearer <CRON_SECRET>`
- Every 15 minutes

A healthy run answers `{ "ok": true, "counters": { ... } }`. Each run sends the most recent
reminder time that has passed, provided it passed within the last 90 minutes. If the scheduler
was down for a slot, that slot is skipped rather than sent late, and each person gets at most
one notification per slot however often the job runs. Pushes expire after two hours, so a phone
that was off all evening doesn't get the afternoon nudge at night.

On iPhone and iPad, web push only works once the site is added to the Home Screen. The app
says so when someone tries to turn reminders on in Safari.

## Streaks

The streak isn't stored anywhere. It's worked out from `diary_entries` on each request, in the
timezone the browser reports, so deleting an entry or changing timezone can never leave it
wrong. One missed night is forgiven once a week (a "rest night"). Set `STREAK_GRACE_ENABLED=false`
for strict counting. The full design is in [docs/streaks-frd.md](docs/streaks-frd.md).

Entry timestamps come from the browser, but if one is more than five minutes off the server's
clock the server uses its own time. That stops anyone back-dating a streak without refusing
entries from phones with a drifting clock.

## API

All routes are under `/api`. Everything except auth and cron needs `Authorization: Bearer
<access token>`. Sending `X-Client-Timezone` (an IANA name) lets the server get dates right
for someone who hasn't saved reminder settings yet.

| Route | What it does |
| --- | --- |
| `POST /auth/signup`, `/auth/login`, `/auth/refresh`, `/auth/logout` | The usual |
| `POST /auth/resend-confirmation` | Another confirmation mail |
| `POST /auth/forgot-password` | Mails a reset link |
| `POST /auth/update-password` | Sets a new password using the reset link's token |
| `GET /auth/me` | Who the token belongs to |
| `GET /entries` | Every entry, oldest first |
| `POST /entries` | Saves one; the response includes the updated streak |
| `GET /streak` | Current streak, history for the calendar, next milestone |
| `PUT /streak/settings` | `{ "visible": false }` hides streaks (they keep counting) |
| `GET /reminders/status` | Whether reminders are on, the times they go out, and the VAPID public key |
| `PUT /reminders/settings` | Any of `timezone`, `enabled`, `subscription` (register this browser) or `endpoint` (forget it); answers with the new status. The reminder switch is this one request |
| `GET /reminders/push/public-key` | VAPID public key on its own |
| `POST /reminders/push/subscribe`, `/unsubscribe` | Older way to register or remove a browser, still answered |
| `POST /cron/reminders-dispatch` | The reminder job (needs `CRON_SECRET`) |
| `GET /health` | `{ "ok": true }` |

## Deploying

`vercel.json` serves `public/` as static files and sends `/api/*` to the Express app in
`api/index.js`. Set the same environment variables in the Vercel project as in `.env`, with
`PUBLIC_SITE_URL` and `FRONTEND_ORIGIN` both set to `https://starmapdiary.muscodes.com`.
Pushing to `main` deploys.

## Analytics

The page loads Vercel Web Analytics and Speed Insights from `/_vercel/...`. Both also have to be
switched on in the Vercel project (the **Analytics** and **Speed Insights** tabs), or the
scripts load and record nothing. Email links arrive with the session in the URL fragment, so
both are given a filter that drops the fragment before anything is sent.

## Tests

```bash
npm test
```

Node's built-in test runner, no extra packages. The tests cover the streak engine, reminder
scheduling and dispatch (with an in-memory stand-in for Supabase), pagination, entry validation,
and the browser's session handling.

## Where things are

```
public/              everything the browser loads
  js/app.js          wiring: auth screens, composer, reader, log
  js/features/       streaks and reminders
  js/three/          the sky: scene, layout, post-processing
  styles/main.css    the only stylesheet
  icons/             app icon, maskable icon, favicon and notification badge; the .svg files
                     are the sources, the .png files are renders of them
  sw.js              service worker, only for push notifications
src/                 the API
  routes/            one file per area
  services/          reminder and streak logic
  lib/               Supabase clients, pagination
supabase/schema.sql  tables, row-level security, the streak date function
scripts/             vendoring three.js and fonts, seeding sample data
docs/                the streaks design document
design/              the interface design handoff
test/                unit tests
```

three.js and the two typefaces are copied into `public/vendor` by `npm run vendor:three` and
`npm run vendor:fonts`, so the site loads nothing from third-party origins. Run them after
bumping either package.
