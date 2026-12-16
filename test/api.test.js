import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import { createApp } from '../src/app.js';
import { nodeSqliteAdapter } from '../src/db-adapters.js';
import { expand } from '../src/recurrence.js';

const ADMIN = { email: 'admin@example.com', password: 'correct-horse-battery', name: 'Ada Admin' };
let server, base;

const start = async (opts) => {
  const app = createApp({ db: await nodeSqliteAdapter(':memory:'), ...opts });
  return new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0 }, (info) => resolve({ s, url: `http://127.0.0.1:${info.port}` }));
  });
};

before(async () => {
  ({ s: server, url: base } = await start({ bootstrapAdmin: ADMIN }));
});
after(() => server.close());

// Minimal cookie-aware client.
function client(baseUrl) {
  let cookie = '';
  return async (method, path, body, { csrf = true } = {}) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (csrf) headers['X-Requested-With'] = 'test';
    if (body) headers['content-type'] = 'application/json';
    const res = await fetch((baseUrl || base) + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, data };
  };
}

async function signedIn(creds = ADMIN) {
  const c = client();
  const r = await c('POST', '/api/login', { email: creds.email, password: creds.password });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return c;
}

test('everything requires sign-in', async () => {
  const c = client();
  assert.equal((await c('GET', '/api/events?from=2026-12-01&to=2027-01-01')).status, 401);
  assert.equal((await c('GET', '/api/venues')).status, 401);
  assert.equal((await c('POST', '/api/events', { title: 'x' })).status, 401);
  const s = await c('GET', '/api/session');
  assert.equal(s.status, 200);
  assert.equal(s.data.user, null);
});

test('wrong password and unknown email are rejected', async () => {
  const c = client();
  assert.equal((await c('POST', '/api/login', { email: ADMIN.email, password: 'nope-nope-nope' })).status, 401);
  assert.equal((await c('POST', '/api/login', { email: 'who@example.com', password: ADMIN.password })).status, 401);
});

test('writes without the CSRF header are refused', async () => {
  const c = await signedIn();
  const r = await c('POST', '/api/venues', { name: 'Nope' }, { csrf: false });
  assert.equal(r.status, 403);
});

test('create, read, update, delete an event with authorship and conflict warning', async () => {
  const c = await signedIn();
  const venues = (await c('GET', '/api/venues')).data;
  const venue_id = venues[0].id;

  const a = await c('POST', '/api/events', { title: 'Afrobeats Night', venue_id, category: 'dj-night', start: '2026-12-12T21:00', end: '2026-12-13T03:00' });
  assert.equal(a.status, 201, JSON.stringify(a.data));
  assert.equal(a.data.event.created_by_name, ADMIN.name);
  assert.deepEqual(a.data.conflicts, []);

  const b = await c('POST', '/api/events', { title: 'Private party', venue_id, category: 'private-hire', start: '2026-12-12T23:00', end: '2026-12-13T01:00', status: 'tentative' });
  assert.equal(b.status, 201);
  assert.equal(b.data.conflicts.length, 1);
  assert.equal(b.data.conflicts[0].title, 'Afrobeats Night');

  const list = await c('GET', '/api/events?from=2026-12-01&to=2027-01-01');
  assert.deepEqual(list.data.map((e) => e.title), ['Afrobeats Night', 'Private party']);

  const upd = await c('PUT', `/api/events/${b.data.event.id}`, { ...b.data.event, status: 'cancelled' });
  assert.equal(upd.status, 200);
  assert.deepEqual(upd.data.conflicts, []); // cancelled events never conflict

  assert.equal((await c('DELETE', `/api/events/${b.data.event.id}`)).status, 204);
  assert.equal((await c('GET', `/api/events/${b.data.event.id}`)).status, 404);
});

test('validation errors', async () => {
  const c = await signedIn();
  assert.equal((await c('POST', '/api/events', { title: '', start: '2026-12-01T10:00', end: '2026-12-01T11:00' })).status, 400);
  assert.equal((await c('POST', '/api/events', { title: 'x', start: '2026-12-01T10:00', end: '2026-12-01T09:00' })).status, 400);
  assert.equal((await c('POST', '/api/events', { title: 'x', start: 'tomorrow', end: '2026-12-01T09:00' })).status, 400);
  assert.equal((await c('POST', '/api/events', { title: 'x', start: '2026-12-01T10:00', end: '2026-12-01T11:00', ticket_url: 'javascript:alert(1)' })).status, 400);
  assert.equal((await c('GET', '/api/events?from=2026-01-01&to=2028-01-01')).status, 400);
});

test('weekly series expands, and single occurrences can be removed', async () => {
  const c = await signedIn();
  const r = await c('POST', '/api/events', {
    title: 'Sunday Brunch', category: 'brunch', start: '2027-01-03T12:00', end: '2027-01-03T16:00', recurrence: 'weekly', recur_until: '2027-01-31',
  });
  assert.equal(r.status, 201);
  const id = r.data.event.id;
  const get = async () => (await c('GET', '/api/events?from=2027-01-01&to=2027-03-01&category=brunch')).data.map((e) => e.occurrence);
  assert.deepEqual(await get(), ['2027-01-03', '2027-01-10', '2027-01-17', '2027-01-24', '2027-01-31']);
  assert.equal((await c('DELETE', `/api/events/${id}?occurrence=2027-01-17`)).status, 200);
  assert.deepEqual(await get(), ['2027-01-03', '2027-01-10', '2027-01-24', '2027-01-31']);
});

test('monthly recurrence skips months without the date', () => {
  const ev = { id: 1, title: 'x', start: '2027-01-31T19:00', end: '2027-01-31T22:00', recurrence: 'monthly', recur_until: null, exdates: '[]' };
  const occ = expand(ev, '2027-01-01T00:00', '2027-06-01T00:00').map((o) => o.occurrence);
  assert.deepEqual(occ, ['2027-01-31', '2027-03-31', '2027-05-31']);
});

test('staff management: admins add managers, managers cannot', async () => {
  const admin = await signedIn();
  const mgr = { email: 'mo@example.com', password: 'manager-password-1', name: 'Mo Manager' };
  const r = await admin('POST', '/api/users', mgr);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.role, 'manager');
  assert.equal(r.data.password_hash, undefined);
  assert.equal((await admin('POST', '/api/users', mgr)).status, 409);
  assert.equal((await admin('POST', '/api/users', { ...mgr, email: 'short@example.com', password: 'short' })).status, 400);

  const m = await signedIn(mgr);
  // Managers share the same calendar and can edit it...
  const ev = await m('POST', '/api/events', { title: 'Mo event', start: '2027-02-01T10:00', end: '2027-02-01T11:00' });
  assert.equal(ev.status, 201);
  assert.equal(ev.data.event.created_by_name, 'Mo Manager');
  const seenByAdmin = await admin('GET', `/api/events/${ev.data.event.id}`);
  assert.equal(seenByAdmin.data.title, 'Mo event');
  // ...but can't manage accounts.
  assert.equal((await m('POST', '/api/users', { ...mgr, email: 'x@example.com' })).status, 403);

  // Removing a user ends their sessions immediately.
  assert.equal((await admin('DELETE', `/api/users/${r.data.id}`)).status, 204);
  assert.equal((await m('GET', '/api/venues')).status, 401);
});

test('last admin cannot be removed or demoted', async () => {
  const admin = await signedIn();
  const me = (await admin('GET', '/api/config')).data.user;
  assert.equal((await admin('DELETE', `/api/users/${me.id}`)).status, 400);
  assert.equal((await admin('PUT', `/api/users/${me.id}`, { role: 'manager' })).status, 400);
});

test('changing password signs out other sessions', async () => {
  const user = { email: 'pw@example.com', password: 'first-password-1', name: 'Pat' };
  const admin = await signedIn();
  await admin('POST', '/api/users', user);
  const s1 = await signedIn(user);
  const s2 = await signedIn(user);
  const r = await s1('POST', '/api/me/password', { current: user.password, next: 'second-password-2' });
  assert.equal(r.status, 200);
  assert.equal((await s1('GET', '/api/venues')).status, 200);
  assert.equal((await s2('GET', '/api/venues')).status, 401);
});

test('private iCal feed works only with a valid token and can be reset', async () => {
  const c = await signedIn();
  const { feedToken } = (await c('GET', '/api/config')).data;
  const ok = await fetch(`${base}/calendar/${feedToken}.ics`);
  assert.equal(ok.status, 200);
  const body = await ok.text();
  assert.match(body, /BEGIN:VCALENDAR/);
  assert.match(body, /SUMMARY:Afrobeats Night/);
  assert.match(body, /RRULE:FREQ=WEEKLY;UNTIL=20270131T235959Z/);
  assert.match(body, /EXDATE;TZID=Europe\/London:20270117T120000/);
  assert.equal((await fetch(`${base}/calendar/not-a-real-token.ics`)).status, 404);

  const reset = await c('POST', '/api/me/feed-token', {});
  assert.notEqual(reset.data.feedToken, feedToken);
  assert.equal((await fetch(`${base}/calendar/${feedToken}.ics`)).status, 404);
  assert.equal((await fetch(`${base}/calendar/${reset.data.feedToken}.ics`)).status, 200);
});

test('first-run setup creates the first admin exactly once', async () => {
  const { s, url } = await start({});
  try {
    const c = client(url);
    assert.equal((await c('GET', '/api/session')).data.needsSetup, true);
    assert.equal((await c('POST', '/api/setup', { name: 'Owner', email: 'owner@example.com', password: 'short' })).status, 400);
    const r = await c('POST', '/api/setup', { name: 'Owner', email: 'owner@example.com', password: 'owner-password-1' });
    assert.equal(r.status, 201);
    assert.equal(r.data.user.role, 'admin');
    assert.equal((await c('GET', '/api/config')).status, 200); // signed in straight away
    const other = client(url);
    assert.equal((await other('POST', '/api/setup', { name: 'Intruder', email: 'x@example.com', password: 'intruder-pass-1' })).status, 403);
    assert.equal((await other('GET', '/api/session')).data.needsSetup, false);
  } finally {
    s.close();
  }
});

test('login locks for a minute after 5 wrong passwords', async () => {
  const { s, url } = await start({ bootstrapAdmin: ADMIN });
  try {
    const c = client(url);
    for (let i = 0; i < 5; i++) assert.equal((await c('POST', '/api/login', { email: ADMIN.email, password: 'wrong-password-x' })).status, 401);
    assert.equal((await c('POST', '/api/login', { email: ADMIN.email, password: ADMIN.password })).status, 429);
  } finally {
    s.close();
  }
});

test('feed is subscription-ready for Apple / Google / Outlook', async () => {
  const c = await signedIn();
  const { feedToken } = (await c('GET', '/api/config')).data;
  const venue = (await c('POST', '/api/venues', { name: 'Feed Lounge', color: '#123456' })).data;
  const ev = (await c('POST', '/api/events', {
    title: 'Feed test, with; specials', venue_id: venue.id, start: '2027-06-05T20:00', end: '2027-06-06T01:00', contact: 'Ola',
  })).data.event;

  const get = async (q = '') => {
    const r = await fetch(`${base}/calendar/${feedToken}.ics${q}`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/calendar/);
    return r.text();
  };
  const body = await get();
  for (const re of [/BEGIN:VTIMEZONE\r\nTZID:Europe\/London/, /REFRESH-INTERVAL;VALUE=DURATION:PT15M/, /X-PUBLISHED-TTL:PT15M/,
    /DTSTART;TZID=Europe\/London:20270605T200000/, /SUMMARY:Feed test\\, with\\; specials/, /LOCATION:Feed Lounge/,
    new RegExp(`UID:enish-event-${ev.id}@enish-calendar`)]) assert.match(body, re);
  assert.ok(body.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75), 'lines are folded');

  // Editing bumps SEQUENCE so subscribed calendars replace their copy.
  const seq = (txt) => Number(new RegExp(`UID:enish-event-${ev.id}@enish-calendar\\r\\n(?:.*\\r\\n)*?SEQUENCE:(\\d+)`).exec(txt)[1]);
  const before = seq(body);
  await new Promise((r) => setTimeout(r, 1100));
  await c('PUT', `/api/events/${ev.id}`, { ...ev, title: 'Feed test renamed' });
  const after = await get();
  assert.ok(seq(after) > before, 'sequence increases');
  assert.match(after, /SUMMARY:Feed test renamed/);

  // Venue filter
  const only = await get(`?venue=${venue.id}`);
  assert.match(only, /X-WR-CALNAME:Enish Events – Feed Lounge/);
  assert.match(only, /Feed test renamed/);
  assert.doesNotMatch(only, /Afrobeats Night/);
});

// ---------- invites & password reset ----------
const linkFrom = (text) => /https?:\/\/\S+#(invite|reset)=([\w-]+)/.exec(text);

test('admin invites a new manager by email; they set a password from the link', async () => {
  const outbox = [];
  const { s, url } = await start({ bootstrapAdmin: ADMIN, sendEmail: async (m) => { outbox.push(m); }, appUrl: 'https://cal.example' });
  try {
    const admin = client(url);
    await admin('POST', '/api/login', { email: ADMIN.email, password: ADMIN.password });
    const r = await admin('POST', '/api/users', { name: 'Ify', email: 'ify@example.com' });
    assert.equal(r.status, 201);
    assert.deepEqual(r.data.invite, { sent: true });
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].to.email, 'ify@example.com');
    assert.match(outbox[0].subject, /added to the Enish Events calendar/);
    assert.match(outbox[0].html, /Set your password/);
    const [, purpose, token] = linkFrom(outbox[0].text);
    assert.equal(purpose, 'invite');
    assert.ok(outbox[0].text.includes('https://cal.example/#invite='));

    // No password yet: can't sign in.
    const ify = client(url);
    assert.equal((await ify('POST', '/api/login', { email: 'ify@example.com', password: '' })).status, 401);

    assert.equal((await ify('POST', '/api/token/check', { token })).data.name, 'Ify');
    assert.equal((await ify('POST', '/api/token/accept', { token, password: 'short' })).status, 400);
    const ok = await ify('POST', '/api/token/accept', { token, password: 'ify-own-password' });
    assert.equal(ok.status, 200);
    assert.equal((await ify('GET', '/api/config')).status, 200); // signed in
    // Link is single-use.
    assert.equal((await client(url)('POST', '/api/token/accept', { token, password: 'another-password' })).status, 400);
    assert.equal((await client(url)('POST', '/api/login', { email: 'ify@example.com', password: 'ify-own-password' })).status, 200);
  } finally { s.close(); }
});

test('invite-all emails every other staff member; failures fall back to a link', async () => {
  const outbox = [];
  const { s, url } = await start({
    bootstrapAdmin: ADMIN,
    sendEmail: async (m) => { if (m.to.email === 'bounce@example.com') throw new Error('mailbox unavailable'); outbox.push(m); },
  });
  try {
    const admin = client(url);
    await admin('POST', '/api/login', { email: ADMIN.email, password: ADMIN.password });
    await admin('POST', '/api/users', { name: 'Adriel', email: 'adriel@example.com', password: 'temporary-pass-1' });
    await admin('POST', '/api/users', { name: 'Bounce', email: 'bounce@example.com', password: 'temporary-pass-2' });
    const r = await admin('POST', '/api/users/invite-all', {});
    assert.equal(r.status, 200);
    const byName = Object.fromEntries(r.data.results.map((x) => [x.name, x]));
    assert.equal(Object.keys(byName).length, 2, 'admin is not emailed');
    assert.equal(byName.Adriel.sent, true);
    assert.equal(byName.Adriel.link, undefined);
    assert.equal(byName.Bounce.sent, false);
    assert.match(byName.Bounce.link, /#invite=/);
    // An existing user can still use their old password until they choose a new one.
    assert.equal((await client(url)('POST', '/api/login', { email: 'adriel@example.com', password: 'temporary-pass-1' })).status, 200);
    // Managers can't send invites.
    const m = client(url);
    await m('POST', '/api/login', { email: 'adriel@example.com', password: 'temporary-pass-1' });
    assert.equal((await m('POST', '/api/users/invite-all', {})).status, 403);
  } finally { s.close(); }
});

test('without email configured, invites return a link to share manually', async () => {
  const admin = await signedIn();
  const r = await admin('POST', '/api/users', { name: 'Link Only', email: 'linkonly@example.com' });
  assert.equal(r.status, 201);
  assert.equal(r.data.invite.sent, false);
  assert.match(r.data.invite.link, /\/#invite=[\w-]{30,}$/);
  assert.equal((await admin('GET', '/api/session')).data.emailEnabled, false);
  assert.equal((await client()('POST', '/api/password-reset', { email: 'x@example.com' })).status, 503);
});

test('forgot password emails a reset link without revealing which emails exist', async () => {
  const outbox = [];
  const { s, url } = await start({ bootstrapAdmin: ADMIN, sendEmail: async (m) => { outbox.push(m); } });
  try {
    const c = client(url);
    assert.equal((await c('POST', '/api/password-reset', { email: 'nobody@example.com' })).status, 200);
    assert.equal(outbox.length, 0);
    assert.equal((await c('POST', '/api/password-reset', { email: ADMIN.email })).status, 200);
    assert.equal((await c('POST', '/api/password-reset', { email: ADMIN.email })).status, 200); // throttled, no 2nd email
    assert.equal(outbox.length, 1);
    const [, purpose, token] = linkFrom(outbox[0].text);
    assert.equal(purpose, 'reset');
    assert.equal((await c('POST', '/api/token/accept', { token, password: 'brand-new-password' })).status, 200);
    assert.equal((await client(url)('POST', '/api/login', { email: ADMIN.email, password: ADMIN.password })).status, 401);
    assert.equal((await client(url)('POST', '/api/login', { email: ADMIN.email, password: 'brand-new-password' })).status, 200);
  } finally { s.close(); }
});

test('Resend sender sends the expected request and surfaces errors', async () => {
  const { resendSender } = await import('../src/email.js');
  const realFetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify({ id: 'x' }), { status: 200 }); };
    const send = resendSender('re_test_key', 'Enish Events <calendar@enishcalender.tech>', 'owner@example.com');
    await send({ to: { email: 'ify@example.com', name: 'Ify <O>' }, subject: 'Hi', html: '<b>hi</b>', text: 'hi' });
    assert.equal(calls[0].url, 'https://api.resend.com/emails');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer re_test_key');
    const sent = JSON.parse(calls[0].init.body);
    assert.deepEqual(sent.to, ['Ify O <ify@example.com>']);
    assert.equal(sent.from, 'Enish Events <calendar@enishcalender.tech>');
    assert.equal(sent.reply_to, 'owner@example.com');
    globalThis.fetch = async () => new Response(JSON.stringify({ message: 'The enishcalender.tech domain is not verified' }), { status: 403 });
    await assert.rejects(send({ to: { email: 'a@b.co' }, subject: 's', html: 'h', text: 't' }), /403: The enishcalender.tech domain is not verified/);
  } finally { globalThis.fetch = realFetch; }
});

// ---------- event change notifications ----------
const waitFor = async (fn, ms = 2000) => {
  const t = Date.now();
  while (!fn()) { if (Date.now() - t > ms) throw new Error('timed out waiting'); await new Promise((r) => setTimeout(r, 20)); }
};

test('other staff are emailed when an event is added or edited', async () => {
  const outbox = [];
  const { s, url } = await start({ bootstrapAdmin: ADMIN, sendEmail: async (m) => { outbox.push(m); }, appUrl: 'https://cal.example' });
  try {
    const admin = client(url);
    await admin('POST', '/api/login', { email: ADMIN.email, password: ADMIN.password });
    await admin('POST', '/api/users', { name: 'Ify', email: 'ify@example.com', password: 'ify-password-1' });
    await admin('POST', '/api/users', { name: 'Tola', email: 'tola@example.com', password: 'tola-password-1' });
    await admin('POST', '/api/users', { name: 'Pending', email: 'pending@example.com' }); // invited, hasn't joined yet
    outbox.length = 0;

    // Tola turns event emails off.
    const tola = client(url);
    await tola('POST', '/api/login', { email: 'tola@example.com', password: 'tola-password-1' });
    assert.equal((await tola('GET', '/api/config')).data.notifyEvents, true);
    assert.equal((await tola('PUT', '/api/me/prefs', { notifyEvents: false })).status, 200);
    assert.equal((await tola('GET', '/api/config')).data.notifyEvents, false);

    const ev = (await admin('POST', '/api/events', {
      title: 'Enish Experience', venue_id: 1, category: 'live-music', start: '2026-12-04T21:00', end: '2026-12-05T01:00', recurrence: 'weekly',
    })).data.event;
    await waitFor(() => outbox.length >= 1);
    await new Promise((r) => setTimeout(r, 50));
    await waitFor(() => outbox.length >= 2);
    await new Promise((r) => setTimeout(r, 50));
    // New events: everyone including the author; not opted-out staff, not pending invitees.
    assert.deepEqual(outbox.map((m) => m.to.email).sort(), [ADMIN.email, 'ify@example.com']);
    const toIfy = outbox.find((m) => m.to.email === 'ify@example.com');
    const toAuthor = outbox.find((m) => m.to.email === ADMIN.email);
    assert.equal(toIfy.subject, 'New event: Enish Experience');
    assert.match(toIfy.text, /Ada Admin added a new event/);
    assert.match(toAuthor.text, /You added a new event/);
    assert.match(toIfy.text, /When: Fri 4 Dec 2026, 9pm – 1am/);
    assert.match(toIfy.text, /Repeats: Every Fri/);
    assert.match(toIfy.text, /https:\/\/cal\.example\/#day=2026-12-04/);

    // Edit: only the changed fields are listed.
    outbox.length = 0;
    await admin('PUT', `/api/events/${ev.id}`, { ...ev, end: '2026-12-05T02:00' });
    await waitFor(() => outbox.length >= 1);
    assert.equal(outbox[0].subject, 'Updated: Enish Experience');
    assert.match(outbox[0].text, /When: Fri 4 Dec 2026, 9pm – 1am → Fri 4 Dec 2026, 9pm – 2am/);
    assert.doesNotMatch(outbox[0].text, /Venue:|Category:/);

    // Saving with no real change sends nothing.
    outbox.length = 0;
    await admin('PUT', `/api/events/${ev.id}`, { ...ev, end: '2026-12-05T02:00' });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(outbox.length, 0);

    // Ify edits: the admin (author of the change is Ify) gets it, Ify doesn't.
    const ify = client(url);
    await ify('POST', '/api/login', { email: 'ify@example.com', password: 'ify-password-1' });
    await ify('PUT', `/api/events/${ev.id}`, { ...ev, end: '2026-12-05T02:00', status: 'cancelled' });
    await waitFor(() => outbox.length >= 1);
    assert.deepEqual(outbox.map((m) => m.to.email), [ADMIN.email]);
    assert.match(outbox[0].text, /Ify made changes/);
    assert.match(outbox[0].text, /Status: Confirmed → Cancelled/);
  } finally { s.close(); }
});

test('a failing email never blocks saving an event', async () => {
  const { s, url } = await start({ bootstrapAdmin: ADMIN, sendEmail: async () => { throw new Error('provider down'); } });
  try {
    const admin = client(url);
    await admin('POST', '/api/login', { email: ADMIN.email, password: ADMIN.password });
    await admin('POST', '/api/users', { name: 'Ify', email: 'ify@example.com', password: 'ify-password-1' });
    const r = await admin('POST', '/api/events', { title: 'Still saved', start: '2027-01-01T10:00', end: '2027-01-01T11:00' });
    assert.equal(r.status, 201);
  } finally { s.close(); }
});
