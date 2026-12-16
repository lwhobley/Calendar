import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { serve } from '@hono/node-server';
import { encryptPayload, vapidAuth, generateVapidKeys, isPushEndpoint, b64u } from '../src/webpush.js';
import { createApp } from '../src/app.js';
import { nodeSqliteAdapter } from '../src/db-adapters.js';

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();

// ---- a "browser": creates a subscription and decrypts what arrives (RFC 8291, receiver side) ----
async function makeBrowser() {
  const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = new Uint8Array(await subtle.exportKey('raw', kp.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const hmac = async (k, d) => new Uint8Array(await subtle.sign('HMAC', await subtle.importKey('raw', k, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), d));
  const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
  async function decrypt(body) {
    const salt = body.slice(0, 16);
    const rs = new DataView(body.buffer, body.byteOffset).getUint32(16);
    const idlen = body[20];
    const asPub = body.slice(21, 21 + idlen);
    const ct = body.slice(21 + idlen);
    assert.equal(rs, 4096);
    const asKey = await subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const secret = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: asKey }, kp.privateKey, 256));
    const ikm = (await hmac(await hmac(auth, secret), cat(enc.encode('WebPush: info\0'), pub, asPub, [1]))).slice(0, 32);
    const prk = await hmac(salt, ikm);
    const cek = (await hmac(prk, cat(enc.encode('Content-Encoding: aes128gcm\0'), [1]))).slice(0, 16);
    const nonce = (await hmac(prk, cat(enc.encode('Content-Encoding: nonce\0'), [1]))).slice(0, 12);
    const pt = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), ct));
    assert.equal(pt[pt.length - 1], 2, 'last-record delimiter');
    return new TextDecoder().decode(pt.slice(0, -1));
  }
  return { keys: { p256dh: b64u.encode(pub), auth: b64u.encode(auth) }, decrypt };
}

async function verifyVapid(header, endpoint, publicKey) {
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
  assert.ok(m, 'vapid header format');
  assert.equal(m[4], publicKey);
  const claims = JSON.parse(new TextDecoder().decode(b64u.decode(m[2])));
  assert.equal(claims.aud, new URL(endpoint).origin);
  assert.ok(claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 24 * 3600);
  assert.match(claims.sub, /^(mailto:|https:)/);
  const key = await subtle.importKey('raw', b64u.decode(publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64u.decode(m[3]), enc.encode(`${m[1]}.${m[2]}`)), 'signature valid');
}

test('payload encryption round-trips through an RFC 8291 receiver', async () => {
  const browser = await makeBrowser();
  const msg = JSON.stringify({ title: 'New event: Daydreams — DJ Musko', body: 'Sun 20 Dec 2026, 5pm – 10pm · Enish 🎧' });
  const body = await encryptPayload(msg, browser.keys);
  assert.equal(await browser.decrypt(body), msg);
});

test('VAPID header is a valid ES256 JWT for the push service', async () => {
  const keys = await generateVapidKeys();
  const endpoint = 'https://fcm.googleapis.com/fcm/send/abc';
  await verifyVapid(await vapidAuth(endpoint, { ...keys, subject: 'https://enishcalender.tech' }), endpoint, keys.publicKey);
});

test('only real push services are accepted as endpoints', () => {
  for (const ok of ['https://fcm.googleapis.com/fcm/send/x', 'https://jmt17.google.com/fcm/send/x', 'https://web.push.apple.com/QG', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-par02p.notify.windows.com/w/?token=x']) {
    assert.ok(isPushEndpoint(ok), ok);
  }
  for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.example/fcm.googleapis.com', 'https://169.254.169.254/', 'https://push.apple.com.evil.example/', 'not a url']) {
    assert.ok(!isPushEndpoint(bad), bad);
  }
});

test('adding/editing events pushes to subscribed phones; dead subscriptions are removed', async () => {
  // Fake push service that records what it receives.
  const received = [];
  let respondGoneFor = null;
  const pushSrv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received.push({ url: req.url, headers: req.headers, body: new Uint8Array(Buffer.concat(chunks)) });
      res.writeHead(req.url === respondGoneFor ? 410 : 201).end();
    });
  });
  await new Promise((r) => pushSrv.listen(0, r));
  const pushBase = `http://127.0.0.1:${pushSrv.address().port}`;

  const app = createApp({
    db: await nodeSqliteAdapter(':memory:'),
    bootstrapAdmin: { email: 'gm@example.com', password: 'gm-password-123', name: 'Liffort' },
    appUrl: 'https://cal.example',
    pushEndpointOk: (u) => u.startsWith(pushBase),
  });
  const srv = await new Promise((resolve) => { const s = serve({ fetch: app.fetch, port: 0 }, () => resolve(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const jar = {};
  const call = async (who, method, path, body) => {
    const r = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'x', ...(jar[who] ? { cookie: jar[who] } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = r.headers.get('set-cookie');
    if (set) jar[who] = set.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const waitFor = async (n) => { const t = Date.now(); while (received.length < n) { if (Date.now() - t > 3000) throw new Error(`expected ${n} pushes, got ${received.length}`); await new Promise((r) => setTimeout(r, 20)); } };

  try {
    await call('gm', 'POST', '/api/login', { email: 'gm@example.com', password: 'gm-password-123' });
    await call('gm', 'POST', '/api/users', { name: 'Ify', email: 'ify@example.com', password: 'ify-password-1' });
    await call('ify', 'POST', '/api/login', { email: 'ify@example.com', password: 'ify-password-1' });

    const { publicKey } = (await call('ify', 'GET', '/api/push/config')).data;
    assert.match(publicKey, /^[\w-]{87}$/);
    const ifyPhone = await makeBrowser();
    const gmPhone = await makeBrowser();
    // Rejects a URL that isn't a push service, and junk keys.
    assert.equal((await call('ify', 'POST', '/api/push/subscribe', { subscription: { endpoint: 'https://evil.example/x', keys: ifyPhone.keys } })).status, 400);
    assert.equal((await call('ify', 'POST', '/api/push/subscribe', { subscription: { endpoint: `${pushBase}/ify`, keys: { p256dh: 'x', auth: 'y' } } })).status, 400);
    assert.equal((await call('ify', 'POST', '/api/push/subscribe', { subscription: { endpoint: `${pushBase}/ify`, keys: ifyPhone.keys }, device: 'iPhone' })).status, 201);
    assert.equal((await call('gm', 'POST', '/api/push/subscribe', { subscription: { endpoint: `${pushBase}/gm`, keys: gmPhone.keys } })).status, 201);
    assert.equal((await call('ify', 'GET', '/api/push/config')).data.devices, 1);

    // Test notification goes only to my own device.
    assert.deepEqual((await call('ify', 'POST', '/api/push/test')).data, { sent: 1, failed: 0 });
    assert.equal(received.length, 1);
    assert.equal(received[0].url, '/ify');
    assert.equal(received[0].headers['content-encoding'], 'aes128gcm');
    assert.equal(received[0].headers.ttl, '86400');
    await verifyVapid(received[0].headers.authorization, `${pushBase}/ify`, publicKey);
    assert.match(JSON.parse(await ifyPhone.decrypt(received[0].body)).body, /Test notification/);

    // Liffort adds an event: both phones get it (new events go to everyone, including the author).
    received.length = 0;
    const ev = (await call('gm', 'POST', '/api/events', { title: 'Daydreams — DJ Musko', venue_id: 1, category: 'dj-night', start: '2026-12-20T17:00', end: '2026-12-20T22:00' })).data.event;
    await waitFor(2);
    const toIfy = received.find((r) => r.url === '/ify');
    const note = JSON.parse(await ifyPhone.decrypt(toIfy.body));
    assert.equal(note.title, 'New event: Daydreams — DJ Musko');
    assert.equal(note.body, 'Liffort added · Sun 20 Dec 2026, 5pm – 10pm · Enish');
    assert.equal(note.url, '/#day=2026-12-20');
    assert.ok(received.some((r) => r.url === '/gm'));

    // Ify edits it: only Liffort's phone is notified, with what changed.
    received.length = 0;
    await call('ify', 'PUT', `/api/events/${ev.id}`, { ...ev, end: '2026-12-20T23:00' });
    await waitFor(1);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(received.map((r) => r.url), ['/gm']);
    assert.equal(JSON.parse(await gmPhone.decrypt(received[0].body)).body, 'Ify changed When: Sun 20 Dec 2026, 5pm – 11pm');

    // A phone that unsubscribed (push service says 410 Gone) is cleaned up automatically.
    respondGoneFor = '/gm';
    received.length = 0;
    await call('ify', 'PUT', `/api/events/${ev.id}`, { ...ev, end: '2026-12-20T23:30' });
    await waitFor(1);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal((await call('gm', 'GET', '/api/push/config')).data.devices, 0);

    // Turning off on a device.
    assert.equal((await call('ify', 'POST', '/api/push/unsubscribe', { endpoint: `${pushBase}/ify` })).status, 200);
    assert.equal((await call('ify', 'GET', '/api/push/config')).data.devices, 0);
    assert.equal((await call('ify', 'POST', '/api/push/test')).status, 400);
  } finally {
    srv.close();
    pushSrv.close();
  }
});
