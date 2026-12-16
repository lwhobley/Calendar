# Enish Events — management calendar

A private, shared event calendar for Enish's management team. Every manager signs in with their own
account and sees and edits the same calendar. Nothing is visible without signing in.

## Features

- **Month, week and list views**, with filters by venue and category.
- **Shared editing.** Any manager can add, edit or delete events. Each event records who added it and who last changed it.
- **Repeating events** (weekly or monthly, with an optional end date). You can remove a single date without touching the rest of the series.
- **Overlap warnings.** Saving an event that clashes with another booking at the same venue shows a warning. Cancelled events are ignored.
- **Status.** Confirmed, Tentative / on hold, or Cancelled.
- **Venues.** Add as many as you need, each with its own colour on the calendar.
- **Staff accounts and invites.** Admins add managers by email. Each new manager gets a link to set their own password, and **Email everyone a sign-in link** re-invites the whole team. Staff can reset a forgotten password by email. Removing someone signs them out immediately. Emails are sent through Resend's free plan; see DEPLOY.md.
- **Sync to iPhone, Google Calendar and Outlook.** "Sync to phone" adds the shared calendar in one tap (Apple Calendar subscription, Google "add by URL", Outlook "add from web"), either for all venues or just one. It is a read-only copy that updates automatically: Apple checks about every 15 minutes, Google every few hours. Each manager has a private link they can reset if it leaks.
- **Change emails.** When an event is added, every staff member gets an email, including whoever added it. When one is edited, everyone except the editor does. New events show their details; edits show exactly what changed (before → after). Each email has a button that opens that day. Anyone can turn these off under **Account**. They need email to be set up (see DEPLOY.md).
- **Phone app and push notifications.** The calendar installs like an app (a Progressive Web App) on iPhone, Android and desktop. With notifications on (**Account → Phone notifications**), each device gets an alert when an event is added or changed, and tapping it opens that day. Notifications use standard Web Push sent straight from the Worker. No extra service or account is needed, and the signing keys are generated automatically.
- The page refreshes every minute, so you see changes other managers make.

## Running it

Production runs free on **Cloudflare Workers + D1**. See [DEPLOY.md](DEPLOY.md).

Locally:

```bash
npm install
npm run dev          # Node.js + SQLite at http://localhost:3000
npm run dev:worker   # Cloudflare runtime + local D1 at http://localhost:8787
```

The first visit shows a welcome screen for creating the first admin account. On Node you can also
pre-create it with `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `ADMIN_NAME`.

| Variable (Node)   | Default               | Purpose |
|-------------------|-----------------------|---------|
| `PORT`            | `3000`                | HTTP port |
| `DB_FILE`         | `data/calendar.db`    | SQLite database file |
| `SESSION_SECRET`  | generated, kept in DB | Signs login cookies |
| `CALENDAR_TZ`     | `Europe/London`       | Time zone used for the calendar subscription feed |
| `CALENDAR_NAME`   | `Enish Events`        | Name shown in the app and in calendar apps |
| `TRUST_PROXY`     | —                     | Set when behind an HTTPS reverse proxy |

On Cloudflare, `CALENDAR_TZ` and `CALENDAR_NAME` are set in `wrangler.toml`.

## Development

```bash
npm run dev   # restarts on file changes
npm test      # API + recurrence tests
```

Code layout: `src/app.js` (API and auth, built on Hono), `src/worker.js` (Cloudflare entry point),
`src/server.js` (Node entry point), `src/db-adapters.js` (D1 / node:sqlite), `src/schema.js`,
`src/recurrence.js` (repeating events), `src/ics.js` (calendar feed), `public/` (the web app, no build step).
