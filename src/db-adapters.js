// A tiny async database interface so the same app code runs on Node (node:sqlite) and Cloudflare D1.
//   all(sql, params) -> rows[]      get(sql, params) -> row | null
//   run(sql, params) -> { changes, lastId }      batch(sqlList) -> runs statements in order

export function d1Adapter(d1) {
  const stmt = (sql, params = []) => d1.prepare(sql).bind(...params);
  return {
    async all(sql, params) {
      return (await stmt(sql, params).all()).results;
    },
    async get(sql, params) {
      return (await stmt(sql, params).first()) ?? null;
    },
    async run(sql, params) {
      const r = await stmt(sql, params).run();
      return { changes: r.meta.changes, lastId: r.meta.last_row_id };
    },
    async batch(sqlList) {
      await d1.batch(sqlList.map((s) => d1.prepare(s)));
    },
  };
}

export async function nodeSqliteAdapter(file) {
  const { DatabaseSync } = await import('node:sqlite');
  if (file !== ':memory:') {
    const { mkdirSync } = await import('node:fs');
    const { dirname } = await import('node:path');
    mkdirSync(dirname(file), { recursive: true });
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  // node:sqlite rejects `undefined`; D1 treats it as an error too, so normalise to null.
  const norm = (params = []) => params.map((p) => (p === undefined ? null : p));
  return {
    async all(sql, params) {
      return db.prepare(sql).all(...norm(params));
    },
    async get(sql, params) {
      return db.prepare(sql).get(...norm(params)) ?? null;
    },
    async run(sql, params) {
      const r = db.prepare(sql).run(...norm(params));
      return { changes: Number(r.changes), lastId: Number(r.lastInsertRowid) };
    },
    async batch(sqlList) {
      for (const s of sqlList) db.exec(s);
    },
    raw: db,
  };
}
