'use strict';
// All times are local wall-clock strings ('YYYY-MM-DDTHH:MM'). We do arithmetic by
// treating them as UTC so DST never shifts an event's displayed time.

const toDate = (s) => new Date(s.length === 10 ? `${s}T00:00Z` : `${s}Z`);
const fmt = (d) => d.toISOString().slice(0, 16);
const day = (s) => s.slice(0, 10);

function addInterval(d, recurrence, step, anchorDay) {
  const n = new Date(d);
  if (recurrence === 'weekly') {
    n.setUTCDate(n.getUTCDate() + 7 * step);
    return n;
  }
  // monthly: keep the anchor day-of-month; months without it return null (skipped)
  n.setUTCDate(1);
  n.setUTCMonth(n.getUTCMonth() + step);
  const month = n.getUTCMonth();
  n.setUTCDate(anchorDay);
  return n.getUTCMonth() === month ? n : null;
}

/**
 * Expand an event row into concrete occurrences overlapping [from, to).
 * from/to are 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM' strings.
 */
function expand(ev, from, to) {
  const rangeStart = toDate(from);
  const rangeEnd = toDate(to);
  const start = toDate(ev.start);
  const durMs = toDate(ev.end) - start;
  const exdates = new Set(typeof ev.exdates === 'string' ? JSON.parse(ev.exdates) : ev.exdates || []);
  const out = [];

  const push = (s) => {
    const e = new Date(s.getTime() + durMs);
    if (s < rangeEnd && e > rangeStart && !exdates.has(day(fmt(s)))) {
      out.push({ ...ev, exdates: [...exdates], occurrence: day(fmt(s)), start: fmt(s), end: fmt(e) });
    }
  };

  if (ev.recurrence !== 'weekly' && ev.recurrence !== 'monthly') {
    push(start);
    return out;
  }

  const until = ev.recur_until ? toDate(`${ev.recur_until}T23:59`) : null;
  const anchorDay = start.getUTCDate();
  // Skip ahead cheaply for weekly series that began long before the range.
  let i = 0;
  if (ev.recurrence === 'weekly' && rangeStart - durMs > start) {
    i = Math.max(0, Math.floor((rangeStart - durMs - start) / (7 * 864e5)) - 1);
  }
  for (let guard = 0; guard < 5000; guard++, i++) {
    const s = addInterval(start, ev.recurrence, i, anchorDay);
    if (s === null) continue;
    if (s >= rangeEnd || (until && s > until)) break;
    push(s);
  }
  return out;
}

const overlaps = (a, b) => a.start < b.end && b.start < a.end;

module.exports = { expand, overlaps, toDate, fmt };
