'use strict';

const esc = (s = '') =>
  String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

// RFC 5545 line folding at 75 octets.
function fold(line) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch, 'utf8') > (parts.length ? 74 : 75)) {
      parts.push(cur);
      cur = '';
    }
    cur += ch;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}

const stamp = (s) => s.replace(/[-:]/g, '') + '00'; // 'YYYY-MM-DDTHH:MM' -> 'YYYYMMDDTHHMM00'
const dateOnly = (s) => s.slice(0, 10).replace(/-/g, '');

function nextDay(d) {
  const n = new Date(`${d.slice(0, 10)}T00:00Z`);
  n.setUTCDate(n.getUTCDate() + 1);
  return n.toISOString().slice(0, 10);
}

function toIcs(events, { calName, tz, host }) {
  const now = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Enish//Event Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(calName)}`,
    `X-WR-TIMEZONE:${tz}`,
  ];
  for (const ev of events) {
    lines.push('BEGIN:VEVENT', `UID:event-${ev.id}@${host}`, `DTSTAMP:${now}`);
    if (ev.all_day) {
      lines.push(`DTSTART;VALUE=DATE:${dateOnly(ev.start)}`);
      // DTEND is exclusive for all-day events
      lines.push(`DTEND;VALUE=DATE:${dateOnly(nextDay(ev.end))}`);
    } else {
      lines.push(`DTSTART;TZID=${tz}:${stamp(ev.start)}`, `DTEND;TZID=${tz}:${stamp(ev.end)}`);
    }
    if (ev.recurrence === 'weekly' || ev.recurrence === 'monthly') {
      let rule = `RRULE:FREQ=${ev.recurrence.toUpperCase()}`;
      if (ev.recur_until) rule += `;UNTIL=${dateOnly(ev.recur_until)}T235959Z`;
      lines.push(rule);
      const ex = JSON.parse(ev.exdates || '[]');
      if (ex.length) {
        const time = ev.start.slice(10).replace(/[-:]/g, '') + '00';
        lines.push(
          ev.all_day
            ? `EXDATE;VALUE=DATE:${ex.map(dateOnly).join(',')}`
            : `EXDATE;TZID=${tz}:${ex.map((d) => dateOnly(d) + time).join(',')}`
        );
      }
    }
    lines.push(`SUMMARY:${esc(ev.title)}`);
    const desc = [ev.description, ev.ticket_url && `Tickets: ${ev.ticket_url}`].filter(Boolean).join('\n\n');
    if (desc) lines.push(`DESCRIPTION:${esc(desc)}`);
    if (ev.venue_name) lines.push(`LOCATION:${esc([ev.venue_name, ev.venue_address].filter(Boolean).join(', '))}`);
    if (ev.category) lines.push(`CATEGORIES:${esc(ev.category)}`);
    lines.push(`STATUS:${ev.status === 'cancelled' ? 'CANCELLED' : ev.status === 'tentative' ? 'TENTATIVE' : 'CONFIRMED'}`);
    if (ev.ticket_url) lines.push(`URL:${ev.ticket_url}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

module.exports = { toIcs };
