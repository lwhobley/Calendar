// Schema shared by local SQLite (node:sqlite) and Cloudflare D1. Every statement is idempotent,
// so it is safe to run on every cold start.
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS venues (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL UNIQUE,
    address    TEXT NOT NULL DEFAULT '',
    color      TEXT NOT NULL DEFAULT '#c8102e',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name          TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'manager',  -- admin | manager
    password_hash TEXT NOT NULL,
    session_ver   INTEGER NOT NULL DEFAULT 1,       -- bump to sign the user out everywhere
    feed_token    TEXT NOT NULL UNIQUE,             -- secret for their private iCal feed
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    venue_id    INTEGER REFERENCES venues(id) ON DELETE SET NULL,
    category    TEXT NOT NULL DEFAULT 'other',
    status      TEXT NOT NULL DEFAULT 'confirmed', -- confirmed | tentative | cancelled
    start       TEXT NOT NULL,                      -- local wall-clock 'YYYY-MM-DDTHH:MM'
    end         TEXT NOT NULL,
    all_day     INTEGER NOT NULL DEFAULT 0,
    recurrence  TEXT NOT NULL DEFAULT 'none',       -- none | weekly | monthly
    recur_until TEXT,                               -- 'YYYY-MM-DD' inclusive, null = open-ended
    exdates     TEXT NOT NULL DEFAULT '[]',         -- JSON array of skipped 'YYYY-MM-DD' dates
    ticket_url  TEXT NOT NULL DEFAULT '',
    capacity    INTEGER,
    contact     TEXT NOT NULL DEFAULT '',
    created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_events_start ON events(start)`,
  `CREATE INDEX IF NOT EXISTS idx_events_venue ON events(venue_id)`,
  // One-time links for invites and password resets. Only a hash of the token is stored.
  `CREATE TABLE IF NOT EXISTS login_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose    TEXT NOT NULL,                       -- invite | reset
    expires_at INTEGER NOT NULL,                    -- epoch ms
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  // Per-person settings. No row means the defaults (event emails on).
  `CREATE TABLE IF NOT EXISTS user_prefs (
    user_id       INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    notify_events INTEGER NOT NULL DEFAULT 1
  )`,
  // Phones/browsers that asked for push notifications (Web Push subscriptions).
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint   TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    device     TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS login_attempts (
    key   TEXT PRIMARY KEY,
    n     INTEGER NOT NULL DEFAULT 0,
    until INTEGER NOT NULL DEFAULT 0
  )`,
];
