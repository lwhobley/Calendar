// Web Crypto helpers that work in both Node 22 and Cloudflare Workers.
const enc = new TextEncoder();
const subtle = globalThis.crypto.subtle;

export const b64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export const sha256 = async (s) => b64url(await subtle.digest('SHA-256', enc.encode(s)));

export const randomToken = (bytes = 24) => b64url(globalThis.crypto.getRandomValues(new Uint8Array(bytes)));

// Constant-time comparison of two strings.
export function safeEqual(a, b) {
  const x = enc.encode(String(a));
  const y = enc.encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

// PBKDF2-SHA256. 30k rounds keeps a login inside the Workers free-plan CPU budget (~5ms);
// the round count is stored in each hash so it can be raised later without breaking old ones.
const ROUNDS = 30000;

async function pbkdf2(password, salt, rounds) {
  const key = await subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, key, 256));
}

export async function hashPassword(password) {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ROUNDS}$${b64url(salt)}$${b64url(await pbkdf2(password, salt, ROUNDS))}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, rounds, salt, hash] = String(stored).split('$');
  if (scheme !== 'pbkdf2' || !salt || !hash) return false;
  const actual = await pbkdf2(password, fromB64url(salt), Number(rounds));
  return safeEqual(b64url(actual), hash);
}

export async function hmacSigner(secret) {
  const key = await subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return async (value) => b64url(await subtle.sign('HMAC', key, enc.encode(value)));
}

export function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 10) return 'Password must be at least 10 characters';
  return null;
}
