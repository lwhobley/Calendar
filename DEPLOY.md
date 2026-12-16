# Deploying Enish Events (free, on Cloudflare)

The app runs on **Cloudflare Workers** with a **D1** database, both on Cloudflare's free plan. That plan
includes 100,000 requests a day and 5 GB of storage, far more than a management calendar needs. The site is
always on, served over HTTPS, and the data persists.

The D1 database `enish-calendar` already exists in the Cloudflare account. Its ID is in `wrangler.toml`.

## One-time setup (about 5 minutes, no command line)

1. In the Cloudflare dashboard, open **Workers & Pages → Create → Import a repository**.
2. Connect GitHub if asked, then pick **lwhobley/calendar**.
3. Settings:
   - **Project name:** `enish-calendar`
   - **Production branch:** the branch with this code (`claude/centralized-calendar-app-eulg1g`, or `main` once merged)
   - **Build command:** leave empty
   - **Deploy command:** `npx wrangler deploy` (the default)
4. Click **Deploy**. When it finishes, Cloudflare shows the address, e.g.
   `https://enish-calendar.<your-subdomain>.workers.dev`.
5. **Open that address straight away** and create the first admin account on the welcome screen. Until an
   account exists, whoever opens the site first can claim admin. After that the welcome screen is gone.
6. Sign in, open **Staff**, and add the other managers.

From then on, every push to that branch redeploys automatically.

## Custom domain: enishcalender.tech

The Worker can only use the domain once the domain is managed by Cloudflare (free plan). Steps:

1. **Add the domain to Cloudflare.** In the dashboard: **Add a domain** → `enishcalender.tech` → **Free** plan.
   Cloudflare imports any existing DNS records (there are none yet) and shows **two nameservers**
   (like `xxx.ns.cloudflare.com`).
2. **Point the domain at those nameservers** where you bought it. Its nameservers are currently
   `ns1–ns4.dns.host` (ClouDNS). In your registrar's control panel, replace them with the two Cloudflare ones.
   This usually takes effect within an hour, sometimes up to 24 hours. Cloudflare emails you when the domain is **Active**.
3. **Attach the domain to the app.** Either:
   - uncomment the `routes` block in `wrangler.toml` and push (it deploys automatically), or
   - in the dashboard, open the **calendar** Worker → **Settings → Domains & Routes → Add → Custom domain** → `enishcalender.tech`.

   Cloudflare creates the DNS record and HTTPS certificate automatically. The site is then live at
   **https://enishcalender.tech**.
4. *(Optional)* **Send `www` to the main address.** Under the domain's **Rules → Redirect Rules**, use the
   template *"Redirect from WWW to root"*.

Everyone should then use `https://enishcalender.tech`. Sign-ins are tied to the address, so anyone who
signed in on the `workers.dev` address signs in once more. Calendar-sync links made on the old address keep
working. New ones made from **Sync to phone** use the new domain automatically.

## Invite and password-reset emails (free, via Resend)

The app emails staff a personal link to set their password when an admin adds them. Admins can also
email everyone a sign-in link from **Staff**, and anyone can use **Forgot password?**. Sending uses
[Resend](https://resend.com)'s free plan (3,000 emails a month, 100 a day). Cloudflare's own email
sending needs the paid Workers plan.

1. **Create a free Resend account** at resend.com.
2. **Add the domain:** in Resend, open **Domains → Add domain** → `enishcalender.tech`. Resend lists a few DNS
   records (DKIM and SPF on a `send` subdomain). Click **Auto configure** and sign in to Cloudflare, or copy the
   records into **Cloudflare → enishcalender.tech → DNS** with the proxy (orange cloud) **off**.
   Wait until Resend shows the domain as **Verified**, usually a few minutes.
3. **Create an API key:** in Resend, go to **API Keys → Create** with *Sending access*, limited to `enishcalender.tech`.
4. **Give the key to the app:** in Cloudflare, open **Workers & Pages → calendar → Settings → Variables and Secrets →
   Add**. Set Type **Secret**, Name `RESEND_API_KEY`, and paste the key as the Value. Click **Deploy**.

Emails come from `Enish Events <calendar@enishcalender.tech>`, and replies go to `REPLY_TO`. Both are set in `wrangler.toml`. The sender must be on a domain verified in Resend.
Until the key is added, the Staff screen gives you each person's sign-in link to copy and send yourself.

- **Extra lock-down:** put the site behind **Cloudflare Access** (Zero Trust, free for up to 50 users), so only
  listed email addresses can even load the sign-in page.
- **Backups:** D1 keeps 30 days of point-in-time history (**Storage & Databases → D1 → enish-calendar → Time Travel**).
  For an offline copy: `npx wrangler d1 export enish-calendar --remote --output backup.sql`.

## Phone app and notifications (nothing to set up)

Each manager installs the calendar on their phone once:

- **iPhone / iPad (iOS 16.4 or later):** open https://enishcalender.tech in **Safari**, tap **Share → Add to Home Screen**,
  open **Enish Events** from the Home Screen, sign in, and tap **Turn on** when asked (or **Account → Phone notifications**).
  On iPhone, notifications only work from the Home Screen app, not from a Safari tab.
- **Android:** open the site in Chrome, tap **Install app** (or ⋮ → **Add to Home screen**), then **Turn on** notifications.
- **Computer:** Chrome and Edge show an install icon in the address bar. Notifications also work straight from the browser tab.

**Account → Send a test** checks a device. Alerts go out when an event is added (to everyone, including whoever
added it) or edited (to everyone except the editor). The push signing keys (VAPID) are created automatically on first
use and kept in the database. Phones that uninstall the app are removed automatically.

## Deploying from the command line instead

```bash
npx wrangler login
npx wrangler deploy
```

## Running locally

```bash
npm install
npm run dev:worker   # same runtime as production, with a local D1 copy, at http://localhost:8787
# or: npm run dev    # plain Node.js + SQLite file at data/calendar.db, http://localhost:3000
```

## Other hosts

`npm start` runs the plain Node.js version (Node 22.13+), which stores data in a SQLite file. A `Dockerfile` is
included. Any host works as long as it keeps `/data` on a persistent disk.
