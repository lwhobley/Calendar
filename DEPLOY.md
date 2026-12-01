# Deploying Enish Events

The app is one small Node.js server plus one SQLite database file. It needs a host with a
**persistent disk**, so the database survives restarts and redeploys, and **HTTPS**. Both options
below provide both.

## Option A — Fly.io (recommended, roughly $2–5/month)

Install the CLI (https://fly.io/docs/flyctl/install/) and sign in with `fly auth login`. Then, from this folder:

```bash
fly launch --copy-config --no-deploy --name enish-calendar   # pick another name if it's taken
fly volumes create calendar_data --region lhr --size 1 --yes
fly secrets set \
  SESSION_SECRET="$(openssl rand -hex 32)" \
  ADMIN_EMAIL="you@yourdomain.com" \
  ADMIN_NAME="Your Name" \
  ADMIN_PASSWORD="choose-a-long-password"
fly deploy
```

The app is then live at `https://enish-calendar.fly.dev`. Sign in with the admin details above, then add
the other managers under **Staff**. To use your own domain: `fly certs add calendar.yourdomain.com`, then
create the DNS record it shows you.

Backups: `fly ssh sftp get /data/calendar.db ./backup.db`. Fly also keeps daily snapshots of the volume.

## Option B — Render (roughly $7.25/month: Starter instance plus a 1 GB disk)

1. In Render, choose **New → Blueprint** and pick this GitHub repo. It reads `render.yaml`.
2. When asked, fill in `ADMIN_EMAIL`, `ADMIN_NAME` and `ADMIN_PASSWORD`. `SESSION_SECRET` is generated for you.
3. Deploy. The app is live at the `onrender.com` URL Render shows.

## After the first deploy

- `ADMIN_*` is only used once, to create the first admin. You can remove those secrets afterwards.
- Keep `SESSION_SECRET` fixed. Changing it signs everyone out.
- The 10-character password minimum applies to the first admin too.
