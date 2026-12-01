// Node.js entry point (local development, or any host with a persistent disk).
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { createApp } from './app.js';
import { nodeSqliteAdapter } from './db-adapters.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME } = process.env;

const api = createApp({
  db: await nodeSqliteAdapter(process.env.DB_FILE || path.join(root, 'data', 'calendar.db')),
  sessionSecret: process.env.SESSION_SECRET,
  bootstrapAdmin: ADMIN_EMAIL && ADMIN_PASSWORD ? { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: ADMIN_NAME } : undefined,
  tz: process.env.CALENDAR_TZ || 'Europe/London',
  calName: process.env.CALENDAR_NAME || 'Enish Events',
  trustProxy: !!process.env.TRUST_PROXY,
});

const app = new Hono();
app.use('/*', serveStatic({ root: path.relative(process.cwd(), path.join(root, 'public')) || '.' }));
app.route('/', api);

const port = Number(process.env.PORT) || 3000;
serve({ fetch: app.fetch, port }, () => console.log(`Enish calendar running at http://localhost:${port}`));
