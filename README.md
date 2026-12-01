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
- **Staff accounts.** Admins add and remove managers and reset passwords. Removing someone signs them out immediately.
- **Phone and calendar sync.** Each manager has a private subscription link for Google, Apple or Outlook calendar, and can reset it if it leaks.
- The page refreshes every minute, so you see changes other managers make.

## Running it

Requires Node.js 22.13 or newer. Data is stored in SQLite (built into Node).

```bash
npm install
# First run: creates the first admin account
ADMIN_EMAIL=you@yourdomain.com ADMIN_PASSWORD='a-long-password' ADMIN_NAME='Your Name' \
SESSION_SECRET="$(openssl rand -hex 32)" npm start
```

Open http://localhost:3000, sign in, then use **Staff** to add the other managers.
`ADMIN_*` only matters on the first run. Once any account exists, it is ignored.

| Variable          | Default               | Purpose |
|-------------------|-----------------------|---------|
| `PORT`            | `3000`                | HTTP port |
| `DB_FILE`         | `data/calendar.db`    | SQLite database file. **Back this file up.** |
| `SESSION_SECRET`  | random per start      | Signs login cookies. Set it, or everyone is signed out on restart. |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` | — | First admin, created only when there are no accounts |
| `CALENDAR_TZ`     | `Europe/London`       | Time zone used for the calendar subscription feed |
| `CALENDAR_NAME`   | `Enish Events`        | Name shown in the app and in calendar apps |
| `TRUST_PROXY`     | —                     | Set (e.g. `1`) when running behind a reverse proxy / HTTPS load balancer |

In production, run it behind HTTPS. Session cookies are marked `Secure` automatically when the
request arrives over HTTPS. With a proxy in front, set `TRUST_PROXY`.

## Development

```bash
npm run dev   # restarts on file changes
npm test      # API + recurrence tests
```

Code layout: `src/app.js` (API and auth), `src/recurrence.js` (repeating events),
`src/ics.js` (calendar feed), `src/db.js` (schema), `public/` (the web app, no build step).
