'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const { openDb } = require('./db');
const { expand, overlaps } = require('./recurrence');
const { toIcs } = require('./ics');
const { hashPassword, verifyPassword, DUMMY_HASH, newFeedToken, validatePassword } = require('./auth');

const CATEGORIES = ['live-music', 'dj-night', 'brunch', 'dining', 'private-hire', 'sports', 'cultural', 'staff', 'other'];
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
 * @param {object} opts
 * @param {string} [opts.dbFile]
 * @param {string} [opts.sessionSecret]  HMAC key for session cookies (set in production so restarts don't sign everyone out)
 * @param {{email:string,name?:string,password:string}} [opts.bootstrapAdmin]  created only when there are no users yet
 */
function createApp({ dbFile = ':memory:', sessionSecret, bootstrapAdmin, tz = 'Europe/London', calName = 'Enish Events' } = {}) {
  const db = openDb(dbFile);
  const secret = sessionSecret || crypto.randomBytes(32).toString('hex');

  const userCount = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (userCount() === 0 && bootstrapAdmin) {
    const err = validatePassword(bootstrapAdmin.password) || (EMAIL_RE.test(bootstrapAdmin.email.trim()) ? null : 'ADMIN_EMAIL is not a valid email');
    if (err) throw new Error(`Cannot create first admin: ${err}`);
    db.prepare('INSERT INTO users (email, name, role, password_hash, feed_token) VALUES (?, ?, ?, ?, ?)').run(
      bootstrapAdmin.email.trim(), bootstrapAdmin.name || 'Admin', 'admin', hashPassword(bootstrapAdmin.password), newFeedToken()
    );
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.use((_req, res, next) => {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });

  app.get('/healthz', (_req, res) => {
    db.prepare('SELECT 1').get();
    res.type('text/plain').send('ok');
  });

  // ---------- sessions ----------
  const sign = (v) => crypto.createHmac('sha256', secret).update(v).digest('base64url');
  const issueToken = (u) => {
    const payload = `${u.id}.${u.session_ver}.${Date.now() + SESSION_HOURS * 3600e3}`;
    return `${payload}.${sign(payload)}`;
  };
  const readCookie = (req, name) => {
    const m = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${name}=`));
    return m ? decodeURIComponent(m.slice(name.length + 1)) : null;
  };
  const sigOk = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const publicUser = (u) => u && { id: u.id, email: u.email, name: u.name, role: u.role };

  function currentUser(req) {
    const tok = readCookie(req, COOKIE);
    if (!tok) return null;
    const parts = tok.split('.');
    if (parts.length !== 4) return null;
    const [uid, ver, exp, sig] = parts;
    if (!sigOk(sig, sign(`${uid}.${ver}.${exp}`)) || Number(exp) < Date.now()) return null;
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(uid));
    return u && String(u.session_ver) === ver ? u : null;
  }

  const requireUser = (req, _res, next) => {
    req.user = currentUser(req);
    next(req.user ? undefined : new HttpError(401, 'Please sign in'));
  };
  const requireAdmin = (req, _res, next) =>
    next(req.user?.role === 'admin' ? undefined : new HttpError(403, 'Only admins can manage staff accounts'));

  // State-changing requests must carry a custom header, which other sites can't send without a
  // CORS preflight we never grant (defence in depth on top of SameSite=Strict cookies).
  const sameOrigin = (req, _res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    next(req.get('X-Requested-With') ? undefined : new HttpError(403, 'Missing X-Requested-With header'));
  };
  app.use('/api', sameOrigin);

  const setSession = (req, res, token, maxAge) =>
    res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${req.secure ? '; Secure' : ''}`);

  // Simple per-IP throttle on login.
  const attempts = new Map();
  app.post('/api/login', (req, res) => {
    const a = attempts.get(req.ip) || { n: 0, until: 0 };
    if (a.until > Date.now()) throw new HttpError(429, 'Too many attempts — try again in a minute');
    const email = String(req.body?.email ?? '').trim();
    const password = String(req.body?.password ?? '');
    const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    const ok = verifyPassword(password, u ? u.password_hash : DUMMY_HASH) && !!u;
    if (!ok) {
      a.n += 1;
      if (a.n >= 5) Object.assign(a, { n: 0, until: Date.now() + 60e3 });
      attempts.set(req.ip, a);
      throw new HttpError(401, 'Incorrect email or password');
    }
    attempts.delete(req.ip);
    setSession(req, res, issueToken(u), SESSION_HOURS * 3600);
    res.json({ user: publicUser(u) });
  });

  app.post('/api/logout', (req, res) => {
    setSession(req, res, '', 0);
    res.json({ ok: true });
  });

  // Unauthenticated: lets the page decide whether to show the sign-in screen.
  app.get('/api/session', (req, res) => {
    const u = currentUser(req);
    res.json({ user: publicUser(u), calName, needsSetup: userCount() === 0 });
  });

  // ---------- private iCal feed (token in URL, so calendar apps can subscribe) ----------
  app.get('/calendar/:token.ics', (req, res) => {
    const u = db.prepare('SELECT id FROM users WHERE feed_token = ?').get(String(req.params.token));
    if (!u) throw new HttpError(404, 'Not found');
    let sql = `${EVENT_SELECT} WHERE e.status != 'cancelled'`;
    const params = [];
    if (req.query.venue) { sql += ' AND e.venue_id = ?'; params.push(Number(req.query.venue)); }
    sql += ' ORDER BY e.start';
    res.type('text/calendar; charset=utf-8').setHeader('Cache-Control', 'private, max-age=300');
    res.send(toIcs(db.prepare(sql).all(...params), { calName, tz, host: req.hostname || 'enish.local' }));
  });

  // Everything below requires a signed-in manager.
  app.use('/api', requireUser);

  app.get('/api/config', (req, res) => {
    res.json({ tz, calName, categories: CATEGORIES, statuses: STATUSES, user: publicUser(req.user), feedToken: req.user.feed_token });
  });

  // ---------- own account ----------
  app.post('/api/me/password', (req, res) => {
    const { current, next: pw } = req.body || {};
    if (!verifyPassword(String(current ?? ''), req.user.password_hash)) throw new HttpError(400, 'Current password is incorrect');
    const err = validatePassword(pw);
    if (err) throw new HttpError(400, err);
    db.prepare('UPDATE users SET password_hash = ?, session_ver = session_ver + 1 WHERE id = ?').run(hashPassword(pw), req.user.id);
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    setSession(req, res, issueToken(u), SESSION_HOURS * 3600); // keep this browser signed in, others are signed out
    res.json({ ok: true });
  });
  app.post('/api/me/feed-token', (req, res) => {
    const token = newFeedToken();
    db.prepare('UPDATE users SET feed_token = ? WHERE id = ?').run(token, req.user.id);
    res.json({ feedToken: token });
  });

  // ---------- staff accounts (admin only) ----------
  const listUsers = () => db.prepare('SELECT id, email, name, role, created_at FROM users ORDER BY name').all();
  app.get('/api/users', (_req, res) => res.json(listUsers()));
  app.post('/api/users', requireAdmin, (req, res) => {
    const b = req.body || {};
    const email = String(b.email ?? '').trim();
    const name = String(b.name ?? '').trim();
    const role = b.role ?? 'manager';
    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'A valid email is required');
    if (!name) throw new HttpError(400, 'Name is required');
    if (!ROLES.includes(role)) throw new HttpError(400, 'Invalid role');
    const err = validatePassword(b.password);
    if (err) throw new HttpError(400, err);
    try {
      const r = db.prepare('INSERT INTO users (email, name, role, password_hash, feed_token) VALUES (?, ?, ?, ?, ?)')
        .run(email, name.slice(0, 120), role, hashPassword(b.password), newFeedToken());
      res.status(201).json(listUsers().find((u) => u.id === Number(r.lastInsertRowid)));
    } catch (e) {
      if (/UNIQUE/.test(e.message)) throw new HttpError(409, 'Someone with that email already has an account');
      throw e;
    }
  });
  app.put('/api/users/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!u) throw new HttpError(404, 'User not found');
    const b = req.body || {};
    const role = b.role ?? u.role;
    if (!ROLES.includes(role)) throw new HttpError(400, 'Invalid role');
    if (u.role === 'admin' && role !== 'admin' && adminCount() <= 1) throw new HttpError(400, 'There must be at least one admin');
    const name = b.name == null ? u.name : String(b.name).trim().slice(0, 120) || u.name;
    db.prepare('UPDATE users SET name = ?, role = ? WHERE id = ?').run(name, role, id);
    if (b.password) {
      const err = validatePassword(b.password);
      if (err) throw new HttpError(400, err);
      db.prepare('UPDATE users SET password_hash = ?, session_ver = session_ver + 1 WHERE id = ?').run(hashPassword(b.password), id);
    }
    res.json(listUsers().find((x) => x.id === id));
  });
  const adminCount = () => db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get().n;
  app.delete('/api/users/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (id === req.user.id) throw new HttpError(400, "You can't remove your own account");
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!u) throw new HttpError(404, 'User not found');
    if (u.role === 'admin' && adminCount() <= 1) throw new HttpError(400, 'There must be at least one admin');
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    res.status(204).end();
  });

  // ---------- venues ----------
  const getVenue = (id) => db.prepare('SELECT * FROM venues WHERE id = ?').get(id);
  const validateVenue = (b) => {
    const name = String(b.name ?? '').trim();
    if (!name) throw new HttpError(400, 'Venue name is required');
    const color = b.color ?? '#c8102e';
    if (!COLOR_RE.test(color)) throw new HttpError(400, 'Colour must be a hex value like #c8102e');
    return { name: name.slice(0, 120), address: String(b.address ?? '').trim().slice(0, 300), color };
  };
  const venueWrite = (fn) => {
    try {
      return fn();
    } catch (e) {
      if (/UNIQUE/.test(e.message)) throw new HttpError(409, 'A venue with that name already exists');
      throw e;
    }
  };

  app.get('/api/venues', (_req, res) => res.json(db.prepare('SELECT * FROM venues ORDER BY name').all()));
  app.post('/api/venues', (req, res) => {
    const v = validateVenue(req.body || {});
    const r = venueWrite(() => db.prepare('INSERT INTO venues (name, address, color) VALUES (?, ?, ?)').run(v.name, v.address, v.color));
    res.status(201).json(getVenue(r.lastInsertRowid));
  });
  app.put('/api/venues/:id', (req, res) => {
    if (!getVenue(req.params.id)) throw new HttpError(404, 'Venue not found');
    const v = validateVenue(req.body || {});
    venueWrite(() => db.prepare('UPDATE venues SET name = ?, address = ?, color = ? WHERE id = ?').run(v.name, v.address, v.color, req.params.id));
    res.json(getVenue(req.params.id));
  });
  app.delete('/api/venues/:id', (req, res) => {
    const r = db.prepare('DELETE FROM venues WHERE id = ?').run(req.params.id);
    if (!r.changes) throw new HttpError(404, 'Venue not found');
    res.status(204).end();
  });

  // ---------- events ----------
  const EVENT_SELECT = `SELECT e.*, v.name AS venue_name, v.address AS venue_address, v.color AS venue_color,
                               cu.name AS created_by_name, uu.name AS updated_by_name
                        FROM events e
                        LEFT JOIN venues v ON v.id = e.venue_id
                        LEFT JOIN users cu ON cu.id = e.created_by
                        LEFT JOIN users uu ON uu.id = e.updated_by`;
  const getEvent = (id) => db.prepare(`${EVENT_SELECT} WHERE e.id = ?`).get(id);
  const present = (ev) => ev && { ...ev, all_day: !!ev.all_day, exdates: typeof ev.exdates === 'string' ? JSON.parse(ev.exdates) : ev.exdates };

  function validateEvent(b) {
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
    if (venue_id !== null && !getVenue(venue_id)) throw new HttpError(400, 'Unknown venue');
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

  function occurrences({ from, to, venue, category, includeCancelled = true }) {
    let sql = `${EVENT_SELECT} WHERE (e.recurrence != 'none' OR (e.start < ? AND e.end > ?))
               AND e.start < ? AND (e.recur_until IS NULL OR e.recur_until >= ?)`;
    const params = [to, from, to, from.slice(0, 10)];
    if (venue) { sql += ' AND e.venue_id = ?'; params.push(Number(venue)); }
    if (category) { sql += ' AND e.category = ?'; params.push(category); }
    if (!includeCancelled) sql += " AND e.status != 'cancelled'";
    return db.prepare(sql).all(...params)
      .flatMap((ev) => expand(ev, from, to))
      .map(present)
      .sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
  }

  // Overlapping, non-cancelled bookings at the same venue (series are checked a year ahead).
  function findConflicts(ev, selfId) {
    if (!ev.venue_id || ev.status === 'cancelled') return [];
    const from = ev.start.slice(0, 10);
    const horizon = new Date(`${from}T00:00Z`);
    horizon.setUTCFullYear(horizon.getUTCFullYear() + 1);
    const to = ev.recurrence === 'none' ? ev.end : horizon.toISOString().slice(0, 16);
    const mine = expand(ev, from, to);
    const others = occurrences({ from, to, venue: ev.venue_id, includeCancelled: false }).filter((o) => o.id !== selfId);
    const hits = [];
    for (const o of others) {
      if (mine.some((m) => overlaps(m, o))) hits.push({ id: o.id, title: o.title, start: o.start, end: o.end });
      if (hits.length >= 10) break;
    }
    return hits;
  }

  const rangeParams = (q) => {
    const ok = (s) => typeof s === 'string' && (DATE_RE.test(s) || DT_RE.test(s));
    if (!ok(q.from) || !ok(q.to)) throw new HttpError(400, 'from and to are required (YYYY-MM-DD)');
    const norm = (s) => (s.length === 10 ? `${s}T00:00` : s);
    const from = norm(q.from), to = norm(q.to);
    if (to <= from) throw new HttpError(400, 'to must be after from');
    if ((new Date(`${to}Z`) - new Date(`${from}Z`)) / 864e5 > 400) throw new HttpError(400, 'Range too large (max 400 days)');
    return { from, to };
  };

  app.get('/api/events', (req, res) => {
    const { from, to } = rangeParams(req.query);
    res.json(occurrences({ from, to, venue: req.query.venue, category: req.query.category }));
  });

  app.get('/api/events/:id', (req, res) => {
    const ev = getEvent(req.params.id);
    if (!ev) throw new HttpError(404, 'Event not found');
    res.json(present(ev));
  });

  const COLS = ['title', 'description', 'venue_id', 'category', 'status', 'start', 'end', 'all_day',
    'recurrence', 'recur_until', 'exdates', 'ticket_url', 'capacity', 'contact'];

  app.post('/api/events', (req, res) => {
    const ev = validateEvent(req.body || {});
    const cols = [...COLS, 'created_by', 'updated_by'];
    const vals = [...COLS.map((c) => ev[c]), req.user.id, req.user.id];
    const r = db.prepare(`INSERT INTO events (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...vals);
    const id = Number(r.lastInsertRowid);
    res.status(201).json({ event: present(getEvent(id)), conflicts: findConflicts(ev, id) });
  });

  app.put('/api/events/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!getEvent(id)) throw new HttpError(404, 'Event not found');
    const ev = validateEvent(req.body || {});
    db.prepare(`UPDATE events SET ${COLS.map((c) => `"${c}" = ?`).join(', ')}, updated_by = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(...COLS.map((c) => ev[c]), req.user.id, id);
    res.json({ event: present(getEvent(id)), conflicts: findConflicts(ev, id) });
  });

  // DELETE /api/events/:id               -> delete the whole event / series
  // DELETE /api/events/:id?occurrence=D  -> skip one date of a recurring series
  app.delete('/api/events/:id', (req, res) => {
    const ev = getEvent(req.params.id);
    if (!ev) throw new HttpError(404, 'Event not found');
    const occ = req.query.occurrence;
    if (occ && ev.recurrence !== 'none') {
      if (!DATE_RE.test(occ)) throw new HttpError(400, 'occurrence must be YYYY-MM-DD');
      const ex = new Set(JSON.parse(ev.exdates));
      ex.add(occ);
      db.prepare(`UPDATE events SET exdates = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(JSON.stringify([...ex].sort()), req.user.id, ev.id);
      return res.json({ event: present(getEvent(ev.id)) });
    }
    db.prepare('DELETE FROM events WHERE id = ?').run(ev.id);
    res.status(204).end();
  });

  // The page shell is static; it shows a sign-in screen until /api/session reports a user.
  app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html' }));

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Internal server error' : err.message });
  });

  app.locals.db = db;
  return app;
}

module.exports = { createApp, CATEGORIES };
