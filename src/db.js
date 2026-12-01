'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS venues (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE,
  address    TEXT NOT NULL DEFAULT '',
  color      TEXT NOT NULL DEFAULT '#c8102e',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'manager', -- admin | manager
  password_hash TEXT NOT NULL,
  session_ver   INTEGER NOT NULL DEFAULT 1,      -- bump to sign the user out everywhere
  feed_token    TEXT NOT NULL UNIQUE,            -- secret for their private iCal feed
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  venue_id    INTEGER REFERENCES venues(id) ON DELETE SET NULL,
  category    TEXT NOT NULL DEFAULT 'other',
  status      TEXT NOT NULL DEFAULT 'confirmed', -- confirmed | tentative | cancelled
  start       TEXT NOT NULL,              -- local wall-clock 'YYYY-MM-DDTHH:MM'
  end         TEXT NOT NULL,
  all_day     INTEGER NOT NULL DEFAULT 0,
  recurrence  TEXT NOT NULL DEFAULT 'none', -- none | weekly | monthly
  recur_until TEXT,                         -- 'YYYY-MM-DD' inclusive, null = open-ended
  exdates     TEXT NOT NULL DEFAULT '[]',   -- JSON array of 'YYYY-MM-DD' skipped occurrences
  ticket_url  TEXT NOT NULL DEFAULT '',
  capacity    INTEGER,
  contact     TEXT NOT NULL DEFAULT '',
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_events_start ON events(start);
CREATE INDEX IF NOT EXISTS idx_events_venue ON events(venue_id);
`;

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM venues').get();
  if (n === 0) {
    db.prepare('INSERT INTO venues (name, color) VALUES (?, ?)').run('Enish', '#c8102e');
  }
  return db;
}

module.exports = { openDb };
