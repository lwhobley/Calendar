'use strict';
const path = require('node:path');
const { createApp } = require('./app');

const port = Number(process.env.PORT) || 3000;
const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME, SESSION_SECRET } = process.env;

if (!SESSION_SECRET) {
  console.warn('⚠  SESSION_SECRET is not set — everyone will be signed out whenever the server restarts.');
}

const app = createApp({
  dbFile: process.env.DB_FILE || path.join(__dirname, '..', 'data', 'calendar.db'),
  sessionSecret: SESSION_SECRET,
  bootstrapAdmin: ADMIN_EMAIL && ADMIN_PASSWORD ? { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: ADMIN_NAME } : undefined,
  tz: process.env.CALENDAR_TZ || 'Europe/London',
  calName: process.env.CALENDAR_NAME || 'Enish Events',
});
// Number of reverse proxies in front of the app (e.g. 1 on Fly/Render), 'true', or a list of proxy IPs.
const tp = process.env.TRUST_PROXY;
if (tp) app.set('trust proxy', /^\d+$/.test(tp) ? Number(tp) : tp === 'true' ? true : tp);

const { n } = app.locals.db.prepare('SELECT COUNT(*) AS n FROM users').get();
if (n === 0) {
  console.error('No staff accounts exist yet. Start the server once with ADMIN_EMAIL and ADMIN_PASSWORD set to create the first admin.');
  process.exit(1);
}

app.listen(port, () => console.log(`Enish calendar running at http://localhost:${port}`));
