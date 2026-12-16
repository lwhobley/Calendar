import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { expand, overlaps } from './recurrence.js';
import { toIcs } from './ics.js';
import { SCHEMA } from './schema.js';
import { hashPassword, verifyPassword, hmacSigner, randomToken, safeEqual, validatePassword, sha256 } from './crypto.js';
import { inviteEmail, resetEmail, eventEmail } from './email.js';
import { eventRows, eventChanges, fmtWhen } from './format.js';
import { generateVapidKeys, sendPush, isPushEndpoint } from './webpush.js';

export const CATEGORIES = ['live-music', 'dj-night', 'brunch', 'dining', 'private-hire', 'sports', 'cultural', 'staff', 'other'];
const STATUSES = ['confirmed', 'tentative', 'cancelled'];
const RECURRENCES = ['none', 'weekly', 'monthly'];
const ROLES = ['admin', 'manager'];
const DT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SESSION_HOURS = 12;
const COOKIE = 'enish_session';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * Build the app around an async DB adapter (see db-adapters.js).
 * @param {object} opts
 * @param {object} opts.db
 * @param {string} [opts.sessionSecret]  if omitted, one is generated once and kept in the database
 * @param {{email:string,name?:string,password:string}} [opts.bootstrapAdmin]  only used while there are no users
 * @param {boolean} [opts.trustProxy]  honour X-Forwarded-Proto when deciding whether cookies are Secure
 */
export function createApp({
  db, sessionSecret, bootstrapAdmin, tz = 'Europe/London', calName = 'Enish Events', trustProxy = false,
  sendEmail = null, // async ({to, subject, html, text}) => void; null = email not configured
  appUrl = null, // base URL for links in emails; defaults to the address the request came in on
  pushEndpointOk = isPushEndpoint, // which push-service URLs we will POST to (tests swap this)
}) {
  // ---------- one-time initialisation (per process / Worker isolate) ----------
  let ready;
  let sign;
  let vapid;
  const init = async () => {
    await db.batch(SCHEMA);
    if (!(await db.get('SELECT 1 AS x FROM venues LIMIT 1'))) {
      await db.run("INSERT OR IGNORE INTO venues (name, color) VALUES ('Enish', '#c8102e')");
    }
    let secret = sessionSecret;
    if (!secret) {
      await db.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('session_secret', ?)", [randomToken(32)]);
      secret = (await db.get("SELECT value FROM settings WHERE key = 'session_secret'")).value;
    }
    sign = await hmacSigner(secret);
    // Web Push signing keys (VAPID): generated on first run and kept in the database.
    if (!(await db.get("SELECT 1 AS x FROM settings WHERE key = 'vapid'"))) {
      await db.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('vapid', ?)", [JSON.stringify(await generateVapidKeys())]);
    }
    const v = JSON.parse((await db.get("SELECT value FROM settings WHERE key = 'vapid'")).value);
    vapid = { ...v, subject: appUrl || 'mailto:calendar@enishcalender.tech' };
    if (bootstrapAdmin && (await userCount()) === 0) {
      const err = validatePassword(bootstrapAdmin.password) || (EMAIL_RE.test(bootstrapAdmin.email.trim()) ? null : 'ADMIN_EMAIL is not a valid email');
      if (err) throw new Error(`Cannot create first admin: ${err}`);
      await createUser({ email: bootstrapAdmin.email.trim(), name: bootstrapAdmin.name || 'Admin', role: 'admin', password: bootstrapAdmin.password });
    }
  };
  const ensureReady = () => (ready ??= init().catch((e) => { ready = undefined; throw e; }));

  const userCount = async () => (await db.get('SELECT COUNT(*) AS n FROM users')).n;
  const adminCount = async () => (await db.get("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'")).n;
  const createUser = async ({ email, name, role, password }) => {
    // Invited users have no password until they follow their link; 'none$...' never verifies.
    const hash = password ? await hashPassword(password) : `none$${randomToken(16)}`;
    const r = await db.run('INSERT INTO users (email, name, role, password_hash, feed_token) VALUES (?, ?, ?, ?, ?)', [
      email, name.slice(0, 120), role, hash, randomToken(),
    ]);
    return r.lastId;
  };

  const app = new Hono();

  app.use('*', async (c, next) => {
    await ensureReady();
    await next();
    c.header('X-Frame-Options', 'DENY');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'same-origin');
  });

  app.onError((err, c) => {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    return c.json({ error: status >= 500 ? 'Internal server error' : err.message }, status);
  });

  const body = async (c) => {
    try {
      return (await c.req.json()) ?? {};
    } catch {
      throw new HttpError(400, 'Invalid JSON body');
    }
  };

  app.get('/healthz', async (c) => {
    await db.get('SELECT 1 AS ok');
    return c.text('ok');
  });

  // ---------- sessions ----------
  const isHttps = (c) =>
    new URL(c.req.url).protocol === 'https:' || (trustProxy && c.req.header('x-forwarded-proto') === 'https');
  const issueToken = async (u) => {
    const payload = `${u.id}.${u.session_ver}.${Date.now() + SESSION_HOURS * 3600e3}`;
    return `${payload}.${await sign(payload)}`;
  };
  const setSession = async (c, u) =>
    setCookie(c, COOKIE, await issueToken(u), {
      path: '/', httpOnly: true, sameSite: 'Strict', secure: isHttps(c), maxAge: SESSION_HOURS * 3600,
    });
  const publicUser = (u) => u && { id: u.id, email: u.email, name: u.name, role: u.role };

  async function currentUser(c) {
    const tok = getCookie(c, COOKIE);
    const parts = tok ? tok.split('.') : [];
    if (parts.length !== 4) return null;
    const [uid, ver, exp, sig] = parts;
    if (!safeEqual(sig, await sign(`${uid}.${ver}.${exp}`)) || Number(exp) < Date.now()) return null;
    const u = await db.get('SELECT * FROM users WHERE id = ?', [Number(uid)]);
    return u && String(u.session_ver) === ver ? u : null;
  }

  // State-changing requests must carry a custom header, which other sites can't send without a
  // CORS preflight we never grant (defence in depth on top of SameSite=Strict cookies).
  app.use('/api/*', async (c, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && !c.req.header('X-Requested-With')) {
      throw new HttpError(403, 'Missing X-Requested-With header');
    }
    await next();
  });

  // Brute-force throttle, stored in the DB so it holds across Worker isolates: 5 misses -> 1 minute lock per email.
  app.post('/api/login', async (c) => {
    const b = await body(c);
    const email = String(b.email ?? '').trim();
    const key = `login:${email.toLowerCase()}`;
    const a = await db.get('SELECT n, until FROM login_attempts WHERE key = ?', [key]);
    if (a && a.until > Date.now()) throw new HttpError(429, 'Too many attempts — try again in a minute');
    const u = await db.get('SELECT * FROM users WHERE email = ?', [email]);
    // Hash even for unknown emails so response time doesn't reveal which accounts exist.
    const ok = (await verifyPassword(String(b.password ?? ''), u ? u.password_hash : 'pbkdf2$30000$AAAAAAAAAAAAAAAAAAAAAA$x')) && !!u;
    if (!ok) {
      const n = (a?.n ?? 0) + 1;
      await db.run(
        'INSERT INTO login_attempts (key, n, until) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET n = excluded.n, until = excluded.until',
        [key, n >= 5 ? 0 : n, n >= 5 ? Date.now() + 60e3 : 0]
      );
      throw new HttpError(401, 'Incorrect email or password');
    }
    if (a) await db.run('DELETE FROM login_attempts WHERE key = ?', [key]);
    await setSession(c, u);
    return c.json({ user: publicUser(u) });
  });

  app.post('/api/logout', (c) => {
    deleteCookie(c, COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  // Unauthenticated: tells the page whether to show sign-in or first-run setup.
  app.get('/api/session', async (c) => {
    const u = await currentUser(c);
    return c.json({ user: publicUser(u), calName, needsSetup: (await userCount()) === 0, emailEnabled: !!sendEmail });
  });

  // First-run setup: creates the first admin. Only works while no accounts exist.
  app.post('/api/setup', async (c) => {
    if ((await userCount()) > 0) throw new HttpError(403, 'Setup has already been completed');
    const b = await body(c);
    const email = String(b.email ?? '').trim();
    const name = String(b.name ?? '').trim();
    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'A valid email is required');
    if (!name) throw new HttpError(400, 'Name is required');
    const err = validatePassword(b.password);
    if (err) throw new HttpError(400, err);
    try {
      await createUser({ email, name, role: 'admin', password: b.password });
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) throw new HttpError(403, 'Setup has already been completed');
      throw e;
    }
    // Two simultaneous setups: keep only the first account.
    const first = await db.get('SELECT * FROM users ORDER BY id LIMIT 1');
    if (first.email.toLowerCase() !== email.toLowerCase()) {
      await db.run('DELETE FROM users WHERE email = ?', [email]);
      throw new HttpError(403, 'Setup has already been completed');
    }
    await setSession(c, first);
    return c.json({ user: publicUser(first) }, 201);
  });

  // ---------- one-time sign-in links (invites and password resets) ----------
  const TOKEN_TTL = { invite: 7 * 24 * 3600e3, reset: 3600e3 };
  const baseUrl = (c) => (appUrl || new URL(c.req.url).origin).replace(/\/$/, '');

  async function issueLink(c, user, purpose) {
    const token = randomToken(32);
    // A new link replaces any earlier unused link of the same kind.
    await db.run('DELETE FROM login_tokens WHERE user_id = ? AND purpose = ?', [user.id, purpose]);
    await db.run('INSERT INTO login_tokens (token_hash, user_id, purpose, expires_at) VALUES (?, ?, ?, ?)',
      [await sha256(token), user.id, purpose, Date.now() + TOKEN_TTL[purpose]]);
    // The token goes in the #fragment so it never reaches server logs or Referer headers.
    return `${baseUrl(c)}/#${purpose}=${token}`;
  }

  async function findToken(token) {
    if (typeof token !== 'string' || token.length < 20) return null;
    const row = await db.get(
      `SELECT t.token_hash, t.purpose, t.expires_at, u.id AS user_id, u.name, u.email
       FROM login_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?`, [await sha256(token)]);
    return row && row.expires_at > Date.now() ? row : null;
  }

  // Sends an invite to one user. Returns { sent, link?, error? }. The link is only returned (to admins)
  // when email isn't configured or failed, so they can share it another way.
  async function sendInvite(c, user, invitedBy) {
    const link = await issueLink(c, user, 'invite');
    if (!sendEmail) return { sent: false, link };
    try {
      await sendEmail({ to: { email: user.email, name: user.name }, ...inviteEmail({ calName, name: user.name, invitedBy, link, appUrl: baseUrl(c) }) });
      return { sent: true };
    } catch (e) {
      console.error('invite email failed', e);
      return { sent: false, link, error: e.message };
    }
  }

  const EXPIRED = 'This link has expired or has already been used. Ask an admin for a new one, or use "Forgot password?".';

  app.post('/api/token/check', async (c) => {
    const t = await findToken((await body(c)).token);
    if (!t) throw new HttpError(400, EXPIRED);
    return c.json({ purpose: t.purpose, name: t.name, email: t.email });
  });

  app.post('/api/token/accept', async (c) => {
    const b = await body(c);
    const t = await findToken(b.token);
    if (!t) throw new HttpError(400, EXPIRED);
    const err = validatePassword(b.password);
    if (err) throw new HttpError(400, err);
    await db.run('UPDATE users SET password_hash = ?, session_ver = session_ver + 1 WHERE id = ?', [await hashPassword(b.password), t.user_id]);
    await db.run('DELETE FROM login_tokens WHERE user_id = ?', [t.user_id]);
    const u = await db.get('SELECT * FROM users WHERE id = ?', [t.user_id]);
    await setSession(c, u);
    return c.json({ user: publicUser(u) });
  });

  // Always answers the same way, so it can't be used to discover which emails have accounts.
  app.post('/api/password-reset', async (c) => {
    if (!sendEmail) throw new HttpError(503, 'Password reset by email is not set up yet. Ask an admin to reset your password.');
    const email = String((await body(c)).email ?? '').trim();
    const key = `reset:${email.toLowerCase()}`;
    const a = await db.get('SELECT n, until FROM login_attempts WHERE key = ?', [key]);
    const u = EMAIL_RE.test(email) && !(a && a.until > Date.now()) && (await db.get('SELECT * FROM users WHERE email = ?', [email]));
    if (u) {
      // At most one reset email per address every 2 minutes.
      await db.run('INSERT INTO login_attempts (key, n, until) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET until = excluded.until',
        [key, Date.now() + 120e3]);
      const link = await issueLink(c, u, 'reset');
      try {
        await sendEmail({ to: { email: u.email, name: u.name }, ...resetEmail({ calName, name: u.name, link }) });
      } catch (e) {
        console.error('reset email failed', e);
      }
    }
    return c.json({ ok: true });
  });

  // ---------- private iCal feed (secret token in the URL so calendar apps can subscribe) ----------
  app.get('/calendar/:file', async (c) => {
    const m = /^(.+)\.ics$/.exec(c.req.param('file'));
    const u = m && (await db.get('SELECT id FROM users WHERE feed_token = ?', [m[1]]));
    if (!u) throw new HttpError(404, 'Not found');
    let sql = `${EVENT_SELECT} WHERE e.status != 'cancelled'`;
    const params = [];
    const venue = c.req.query('venue');
    const category = c.req.query('category');
    if (venue) { sql += ' AND e.venue_id = ?'; params.push(Number(venue)); }
    if (category) { sql += ' AND e.category = ?'; params.push(category); }
    sql += ' ORDER BY e.start';
    const vname = venue && (await db.get('SELECT name FROM venues WHERE id = ?', [Number(venue)]))?.name;
    const name = [calName, vname, category && category.replace(/-/g, ' ')].filter(Boolean).join(' – ');
    const ics = toIcs(await db.all(sql, params), { calName: name, tz });
    return c.body(ics, 200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'private, max-age=300' });
  });

  // ---------- everything below requires a signed-in manager ----------
  const api = new Hono();
  api.use('*', async (c, next) => {
    const u = await currentUser(c);
    if (!u) throw new HttpError(401, 'Please sign in');
    c.set('user', u);
    await next();
  });
  const requireAdmin = (c) => {
    if (c.get('user').role !== 'admin') throw new HttpError(403, 'Only admins can manage staff accounts');
  };

  api.get('/config', async (c) => {
    const u = c.get('user');
    const pref = await db.get('SELECT notify_events FROM user_prefs WHERE user_id = ?', [u.id]);
    return c.json({
      tz, calName, categories: CATEGORIES, statuses: STATUSES, user: publicUser(u), feedToken: u.feed_token,
      emailEnabled: !!sendEmail, notifyEvents: pref ? !!pref.notify_events : true,
    });
  });

  // ---------- own account ----------
  api.post('/me/password', async (c) => {
    const me = c.get('user');
    const { current, next: pw } = await body(c);
    if (!(await verifyPassword(String(current ?? ''), me.password_hash))) throw new HttpError(400, 'Current password is incorrect');
    const err = validatePassword(pw);
    if (err) throw new HttpError(400, err);
    await db.run('UPDATE users SET password_hash = ?, session_ver = session_ver + 1 WHERE id = ?', [await hashPassword(pw), me.id]);
    await setSession(c, await db.get('SELECT * FROM users WHERE id = ?', [me.id])); // others get signed out
    return c.json({ ok: true });
  });
  // ---------- push notifications to phones (PWA) ----------
  api.get('/push/config', async (c) => {
    const { n } = await db.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?', [c.get('user').id]);
    return c.json({ publicKey: vapid.publicKey, devices: n });
  });
  api.post('/push/subscribe', async (c) => {
    const b = await body(c);
    const sub = b.subscription || {};
    const { p256dh, auth } = sub.keys || {};
    if (!pushEndpointOk(String(sub.endpoint || ''))) throw new HttpError(400, 'Unsupported push service');
    if (!/^[\w-]{80,100}$/.test(p256dh || '') || !/^[\w-]{16,32}$/.test(auth || '')) throw new HttpError(400, 'Invalid push subscription');
    const device = String(b.device || '').slice(0, 120);
    await db.run(
      `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, device) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, device = excluded.device`,
      [sub.endpoint, c.get('user').id, p256dh, auth, device]);
    return c.json({ ok: true }, 201);
  });
  api.post('/push/unsubscribe', async (c) => {
    const { endpoint } = await body(c);
    await db.run('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', [String(endpoint || ''), c.get('user').id]);
    return c.json({ ok: true });
  });
  api.post('/push/test', async (c) => {
    const subs = await db.all('SELECT * FROM push_subscriptions WHERE user_id = ?', [c.get('user').id]);
    if (!subs.length) throw new HttpError(400, 'Notifications are not turned on for any of your devices yet');
    const r = await pushTo(subs, { title: calName, body: "Test notification: you'll get alerts like this when events are added or changed.", url: '/', tag: 'test' });
    return c.json(r);
  });

  async function pushTo(subs, payload) {
    let sent = 0, failed = 0;
    for (const s of subs) {
      try {
        const r = await sendPush(s, payload, vapid, { topic: payload.tag });
        if (r.ok) sent++;
        else {
          failed++;
          if (r.gone) await db.run('DELETE FROM push_subscriptions WHERE endpoint = ?', [s.endpoint]);
          else console.error(`push to ${new URL(s.endpoint).host} failed: ${r.status}`);
        }
      } catch (e) {
        failed++;
        console.error('push failed', e);
      }
    }
    return { sent, failed };
  }

  api.put('/me/prefs', async (c) => {
    const b = await body(c);
    if (typeof b.notifyEvents !== 'boolean') throw new HttpError(400, 'notifyEvents must be true or false');
    await db.run('INSERT INTO user_prefs (user_id, notify_events) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET notify_events = excluded.notify_events',
      [c.get('user').id, b.notifyEvents ? 1 : 0]);
    return c.json({ notifyEvents: b.notifyEvents });
  });
  api.post('/me/feed-token', async (c) => {
    const token = randomToken();
    await db.run('UPDATE users SET feed_token = ? WHERE id = ?', [token, c.get('user').id]);
    return c.json({ feedToken: token });
  });

  // ---------- staff accounts ----------
  const listUsers = () => db.all('SELECT id, email, name, role, created_at FROM users ORDER BY name');
  api.get('/users', async (c) => c.json(await listUsers()));
  api.post('/users', async (c) => {
    requireAdmin(c);
    const b = await body(c);
    const email = String(b.email ?? '').trim();
    const name = String(b.name ?? '').trim();
    const role = b.role ?? 'manager';
    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'A valid email is required');
    if (!name) throw new HttpError(400, 'Name is required');
    if (!ROLES.includes(role)) throw new HttpError(400, 'Invalid role');
    // With a password the account is ready to use. Without one, the person gets an invite link to set their own.
    if (b.password) {
      const err = validatePassword(b.password);
      if (err) throw new HttpError(400, err);
    }
    try {
      const id = await createUser({ email, name, role, password: b.password || null });
      const created = (await listUsers()).find((u) => u.id === id);
      const invite = b.password ? null : await sendInvite(c, created, c.get('user').name);
      return c.json({ ...created, invite }, 201);
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) throw new HttpError(409, 'Someone with that email already has an account');
      throw e;
    }
  });
  api.put('/users/:id', async (c) => {
    requireAdmin(c);
    const id = Number(c.req.param('id'));
    const u = await db.get('SELECT * FROM users WHERE id = ?', [id]);
    if (!u) throw new HttpError(404, 'User not found');
    const b = await body(c);
    const role = b.role ?? u.role;
    if (!ROLES.includes(role)) throw new HttpError(400, 'Invalid role');
    if (u.role === 'admin' && role !== 'admin' && (await adminCount()) <= 1) throw new HttpError(400, 'There must be at least one admin');
    if (b.password) {
      const err = validatePassword(b.password);
      if (err) throw new HttpError(400, err);
    }
    const name = b.name == null ? u.name : String(b.name).trim().slice(0, 120) || u.name;
    await db.run('UPDATE users SET name = ?, role = ? WHERE id = ?', [name, role, id]);
    if (b.password) {
      await db.run('UPDATE users SET password_hash = ?, session_ver = session_ver + 1 WHERE id = ?', [await hashPassword(b.password), id]);
    }
    return c.json((await listUsers()).find((x) => x.id === id));
  });
  api.post('/users/:id/invite', async (c) => {
    requireAdmin(c);
    const u = await db.get('SELECT * FROM users WHERE id = ?', [Number(c.req.param('id'))]);
    if (!u) throw new HttpError(404, 'User not found');
    return c.json(await sendInvite(c, u, c.get('user').name));
  });
  // Emails every other staff member a fresh sign-in link.
  api.post('/users/invite-all', async (c) => {
    requireAdmin(c);
    const me = c.get('user');
    const results = [];
    for (const u of await db.all('SELECT * FROM users WHERE id != ? ORDER BY name', [me.id])) {
      results.push({ id: u.id, name: u.name, email: u.email, ...(await sendInvite(c, u, me.name)) });
    }
    return c.json({ results });
  });
  api.delete('/users/:id', async (c) => {
    requireAdmin(c);
    const id = Number(c.req.param('id'));
    if (id === c.get('user').id) throw new HttpError(400, "You can't remove your own account");
    const u = await db.get('SELECT * FROM users WHERE id = ?', [id]);
    if (!u) throw new HttpError(404, 'User not found');
    if (u.role === 'admin' && (await adminCount()) <= 1) throw new HttpError(400, 'There must be at least one admin');
    await db.run('DELETE FROM users WHERE id = ?', [id]);
    return c.body(null, 204);
  });

  // ---------- venues ----------
  const getVenue = (id) => db.get('SELECT * FROM venues WHERE id = ?', [Number(id)]);
  const validateVenue = (b) => {
    const name = String(b.name ?? '').trim();
    if (!name) throw new HttpError(400, 'Venue name is required');
    const color = b.color ?? '#c8102e';
    if (!COLOR_RE.test(color)) throw new HttpError(400, 'Colour must be a hex value like #c8102e');
    return { name: name.slice(0, 120), address: String(b.address ?? '').trim().slice(0, 300), color };
  };
  const venueWrite = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) throw new HttpError(409, 'A venue with that name already exists');
      throw e;
    }
  };

  api.get('/venues', async (c) => c.json(await db.all('SELECT * FROM venues ORDER BY name')));
  api.post('/venues', async (c) => {
    const v = validateVenue(await body(c));
    const r = await venueWrite(() => db.run('INSERT INTO venues (name, address, color) VALUES (?, ?, ?)', [v.name, v.address, v.color]));
    return c.json(await getVenue(r.lastId), 201);
  });
  api.put('/venues/:id', async (c) => {
    const id = c.req.param('id');
    if (!(await getVenue(id))) throw new HttpError(404, 'Venue not found');
    const v = validateVenue(await body(c));
    await venueWrite(() => db.run('UPDATE venues SET name = ?, address = ?, color = ? WHERE id = ?', [v.name, v.address, v.color, Number(id)]));
    return c.json(await getVenue(id));
  });
  api.delete('/venues/:id', async (c) => {
    const r = await db.run('DELETE FROM venues WHERE id = ?', [Number(c.req.param('id'))]);
    if (!r.changes) throw new HttpError(404, 'Venue not found');
    return c.body(null, 204);
  });

  // ---------- events ----------
  const EVENT_SELECT = `SELECT e.*, v.name AS venue_name, v.address AS venue_address, v.color AS venue_color,
                               cu.name AS created_by_name, uu.name AS updated_by_name
                        FROM events e
                        LEFT JOIN venues v ON v.id = e.venue_id
                        LEFT JOIN users cu ON cu.id = e.created_by
                        LEFT JOIN users uu ON uu.id = e.updated_by`;
  const getEvent = (id) => db.get(`${EVENT_SELECT} WHERE e.id = ?`, [Number(id)]);
  const present = (ev) => ev && { ...ev, all_day: !!ev.all_day, exdates: typeof ev.exdates === 'string' ? JSON.parse(ev.exdates) : ev.exdates };

  async function validateEvent(b) {
    const title = String(b.title ?? '').trim();
    if (!title) throw new HttpError(400, 'Title is required');
    const all_day = !!b.all_day;
    let { start, end } = b;
    if (all_day) {
      if (typeof start === 'string' && DATE_RE.test(start.slice(0, 10))) start = `${start.slice(0, 10)}T00:00`;
      if (typeof end === 'string' && DATE_RE.test(end.slice(0, 10))) end = `${end.slice(0, 10)}T23:59`;
    }
    if (!DT_RE.test(start ?? '') || !DT_RE.test(end ?? '')) throw new HttpError(400, 'Start and end must be YYYY-MM-DDTHH:MM');
    if (end <= start) throw new HttpError(400, 'End must be after start');
    const pick = (val, list, dflt, label) => {
      const v = val ?? dflt;
      if (!list.includes(v)) throw new HttpError(400, `Invalid ${label}: ${v}`);
      return v;
    };
    const category = pick(b.category, CATEGORIES, 'other', 'category');
    const status = pick(b.status, STATUSES, 'confirmed', 'status');
    const recurrence = pick(b.recurrence, RECURRENCES, 'none', 'recurrence');
    const recur_until = recurrence === 'none' || !b.recur_until ? null : b.recur_until;
    if (recur_until && (!DATE_RE.test(recur_until) || recur_until < start.slice(0, 10))) {
      throw new HttpError(400, 'Repeat-until must be a date on or after the start date');
    }
    const venue_id = b.venue_id === '' || b.venue_id == null ? null : Number(b.venue_id);
    if (venue_id !== null && !(await getVenue(venue_id))) throw new HttpError(400, 'Unknown venue');
    const ticket_url = String(b.ticket_url ?? '').trim();
    if (ticket_url && !/^https?:\/\//i.test(ticket_url)) throw new HttpError(400, 'Ticket link must start with http:// or https://');
    const capacity = b.capacity === '' || b.capacity == null ? null : Number(b.capacity);
    if (capacity !== null && (!Number.isInteger(capacity) || capacity < 0)) throw new HttpError(400, 'Capacity must be a whole number');
    const exdates = Array.isArray(b.exdates) ? b.exdates.filter((d) => DATE_RE.test(d)) : [];
    return {
      title: title.slice(0, 200),
      description: String(b.description ?? '').slice(0, 5000),
      venue_id, category, status, start, end,
      all_day: all_day ? 1 : 0, recurrence, recur_until,
      exdates: JSON.stringify(recurrence === 'none' ? [] : exdates),
      ticket_url, capacity,
      contact: String(b.contact ?? '').trim().slice(0, 200),
    };
  }

  async function occurrences({ from, to, venue, category, includeCancelled = true }) {
    let sql = `${EVENT_SELECT} WHERE (e.recurrence != 'none' OR (e.start < ? AND e.end > ?))
               AND e.start < ? AND (e.recur_until IS NULL OR e.recur_until >= ?)`;
    const params = [to, from, to, from.slice(0, 10)];
    if (venue) { sql += ' AND e.venue_id = ?'; params.push(Number(venue)); }
    if (category) { sql += ' AND e.category = ?'; params.push(category); }
    if (!includeCancelled) sql += " AND e.status != 'cancelled'";
    return (await db.all(sql, params))
      .flatMap((ev) => expand(ev, from, to))
      .map(present)
      .sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
  }

  // Overlapping, non-cancelled bookings at the same venue (series are checked a year ahead).
  async function findConflicts(ev, selfId) {
    if (!ev.venue_id || ev.status === 'cancelled') return [];
    const from = ev.start.slice(0, 10);
    const horizon = new Date(`${from}T00:00Z`);
    horizon.setUTCFullYear(horizon.getUTCFullYear() + 1);
    const to = ev.recurrence === 'none' ? ev.end : horizon.toISOString().slice(0, 16);
    const mine = expand(ev, from, to);
    const others = (await occurrences({ from, to, venue: ev.venue_id, includeCancelled: false })).filter((o) => o.id !== selfId);
    const hits = [];
    for (const o of others) {
      if (mine.some((m) => overlaps(m, o))) hits.push({ id: o.id, title: o.title, start: o.start, end: o.end });
      if (hits.length >= 10) break;
    }
    return hits;
  }

  const rangeParams = (c) => {
    const q = c.req.query();
    const ok = (s) => typeof s === 'string' && (DATE_RE.test(s) || DT_RE.test(s));
    if (!ok(q.from) || !ok(q.to)) throw new HttpError(400, 'from and to are required (YYYY-MM-DD)');
    const norm = (s) => (s.length === 10 ? `${s}T00:00` : s);
    const from = norm(q.from), to = norm(q.to);
    if (to <= from) throw new HttpError(400, 'to must be after from');
    if ((new Date(`${to}Z`) - new Date(`${from}Z`)) / 864e5 > 400) throw new HttpError(400, 'Range too large (max 400 days)');
    return { from, to };
  };

  api.get('/events', async (c) => {
    const { from, to } = rangeParams(c);
    return c.json(await occurrences({ from, to, venue: c.req.query('venue'), category: c.req.query('category') }));
  });

  api.get('/events/:id', async (c) => {
    const ev = await getEvent(c.req.param('id'));
    if (!ev) throw new HttpError(404, 'Event not found');
    return c.json(present(ev));
  });

  // ---------- "event added / changed" emails to the rest of the team ----------
  // Runs after the response is sent (waitUntil on Workers) so saving never waits on email.
  const background = (c, promise) => {
    const p = promise.catch((e) => console.error('event notification failed', e));
    try { c.executionCtx.waitUntil(p); } catch { /* Node: no execution context; the promise just runs */ }
    return p;
  };
  async function notifyStaff(c, kind, ev, changes = []) {
    const actor = c.get('user');
    // New events go to everyone, including whoever added them (so they see what the team got).
    // Edits go to everyone except the person who made them.
    const includeActor = kind === 'added';

    // Phone notifications: every device that turned them on.
    const subs = await db.all(
      `SELECT s.* FROM push_subscriptions s JOIN users u ON u.id = s.user_id WHERE (u.id != ? OR ?)`,
      [actor.id, includeActor ? 1 : 0]);
    if (subs.length) {
      const where = [fmtWhen(ev), ev.venue_name].filter(Boolean).join(' · ');
      const [k, , after] = changes[0] || [];
      const payload = kind === 'added'
        ? { title: `New event: ${ev.title}`, body: `${actor.name} added · ${where}` }
        : { title: `Updated: ${ev.title}`, body: `${actor.name} changed ${k}: ${after}${changes.length > 1 ? ` (+${changes.length - 1} more)` : ''}` };
      await pushTo(subs, { ...payload, url: `/#day=${ev.start.slice(0, 10)}`, tag: `event-${ev.id}` });
    }

    if (!sendEmail) return;
    const recipients = await db.all(
      `SELECT u.id, u.name, u.email FROM users u LEFT JOIN user_prefs p ON p.user_id = u.id
       WHERE (u.id != ? OR ?) AND COALESCE(p.notify_events, 1) = 1 AND u.password_hash NOT LIKE 'none$%'`,
      [actor.id, includeActor ? 1 : 0]);
    if (!recipients.length) return;
    const base = { calName, kind, ev, rows: eventRows(ev), changes, link: `${baseUrl(c)}/#day=${ev.start.slice(0, 10)}` };
    for (const r of recipients) {
      const msg = eventEmail({ ...base, actor: r.id === actor.id ? 'You' : actor.name });
      try {
        await sendEmail({ to: { email: r.email, name: r.name }, ...msg });
      } catch (e) {
        console.error(`event email to ${r.email} failed`, e);
      }
    }
  }
  const COLS = ['title', 'description', 'venue_id', 'category', 'status', 'start', 'end', 'all_day',
    'recurrence', 'recur_until', 'exdates', 'ticket_url', 'capacity', 'contact'];

  api.post('/events', async (c) => {
    const ev = await validateEvent(await body(c));
    const me = c.get('user').id;
    const cols = [...COLS, 'created_by', 'updated_by'];
    const r = await db.run(
      `INSERT INTO events (${cols.map((x) => `"${x}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
      [...COLS.map((x) => ev[x]), me, me]
    );
    const saved = await getEvent(r.lastId);
    background(c, notifyStaff(c, 'added', saved));
    return c.json({ event: present(saved), conflicts: await findConflicts(ev, r.lastId) }, 201);
  });

  api.put('/events/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const before = await getEvent(id);
    if (!before) throw new HttpError(404, 'Event not found');
    const ev = await validateEvent(await body(c));
    await db.run(
      `UPDATE events SET ${COLS.map((x) => `"${x}" = ?`).join(', ')}, updated_by = ?, updated_at = datetime('now') WHERE id = ?`,
      [...COLS.map((x) => ev[x]), c.get('user').id, id]
    );
    const saved = await getEvent(id);
    const changes = eventChanges(before, saved);
    if (changes.length) background(c, notifyStaff(c, 'updated', saved, changes));
    return c.json({ event: present(saved), conflicts: await findConflicts(ev, id) });
  });

  // DELETE /api/events/:id               -> delete the whole event / series
  // DELETE /api/events/:id?occurrence=D  -> skip one date of a recurring series
  api.delete('/events/:id', async (c) => {
    const ev = await getEvent(c.req.param('id'));
    if (!ev) throw new HttpError(404, 'Event not found');
    const occ = c.req.query('occurrence');
    if (occ && ev.recurrence !== 'none') {
      if (!DATE_RE.test(occ)) throw new HttpError(400, 'occurrence must be YYYY-MM-DD');
      const ex = new Set(JSON.parse(ev.exdates));
      ex.add(occ);
      await db.run(`UPDATE events SET exdates = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`,
        [JSON.stringify([...ex].sort()), c.get('user').id, ev.id]);
      return c.json({ event: present(await getEvent(ev.id)) });
    }
    await db.run('DELETE FROM events WHERE id = ?', [ev.id]);
    return c.body(null, 204);
  });

  app.route('/api', api);
  app.all('/api/*', () => { throw new HttpError(404, 'Not found'); });

  return app;
}
