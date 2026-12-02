// iCalendar (RFC 5545) feed for subscribing from Apple Calendar (iPhone/iPad/Mac), Google Calendar and Outlook.

const esc = (s = '') =>
  String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

// RFC 5545 line folding at 75 octets.
const enc = new TextEncoder();
const byteLen = (s) => enc.encode(s).length;
function fold(line) {
  if (byteLen(line) <= 75) return line;
  const parts = [];
  let cur = '';
  for (const ch of line) {
    if (byteLen(cur + ch) > (parts.length ? 74 : 75)) {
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
// SQLite datetime('now') is UTC 'YYYY-MM-DD HH:MM:SS'
const utcStamp = (sqlDt) => (sqlDt ? sqlDt.replace(' ', 'T').replace(/[-:]/g, '').slice(0, 15) + 'Z' : null);

function nextDay(d) {
  const n = new Date(`${d.slice(0, 10)}T00:00Z`);
  n.setUTCDate(n.getUTCDate() + 1);
  return n.toISOString().slice(0, 10);
}

// Embedded time-zone definitions. Apple and Google also understand a bare IANA TZID, but the RFC requires
// a VTIMEZONE and Outlook won't place events correctly without one.
// Each DTSTART is the first 1970 transition matching its RRULE (local time of the switch).
const dst = (id, std, dl, stdName, dlName, [stdRule, stdStart], [dlRule, dlStart]) => [
  'BEGIN:VTIMEZONE', `TZID:${id}`,
  'BEGIN:DAYLIGHT', `TZOFFSETFROM:${std}`, `TZOFFSETTO:${dl}`, `TZNAME:${dlName}`, `DTSTART:${dlStart}`, `RRULE:${dlRule}`, 'END:DAYLIGHT',
  'BEGIN:STANDARD', `TZOFFSETFROM:${dl}`, `TZOFFSETTO:${std}`, `TZNAME:${stdName}`, `DTSTART:${stdStart}`, `RRULE:${stdRule}`, 'END:STANDARD',
  'END:VTIMEZONE',
];
const fixed = (id, off, name) => [
  'BEGIN:VTIMEZONE', `TZID:${id}`,
  'BEGIN:STANDARD', `TZOFFSETFROM:${off}`, `TZOFFSETTO:${off}`, `TZNAME:${name}`, 'DTSTART:19700101T000000', 'END:STANDARD',
  'END:VTIMEZONE',
];
const eu = (stdHour, dlHour) => [
  ['FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', `19701025T0${stdHour}0000`],
  ['FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', `19700329T0${dlHour}0000`],
];
const US = [['FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', '19701101T020000'], ['FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', '19700308T020000']];
const VTIMEZONES = {
  'Europe/London': dst('Europe/London', '+0000', '+0100', 'GMT', 'BST', ...eu(2, 1)),
  'Europe/Paris': dst('Europe/Paris', '+0100', '+0200', 'CET', 'CEST', ...eu(3, 2)),
  'America/New_York': dst('America/New_York', '-0500', '-0400', 'EST', 'EDT', ...US),
  'America/Chicago': dst('America/Chicago', '-0600', '-0500', 'CST', 'CDT', ...US),
  'America/Los_Angeles': dst('America/Los_Angeles', '-0800', '-0700', 'PST', 'PDT', ...US),
  'Africa/Lagos': fixed('Africa/Lagos', '+0100', 'WAT'),
  'Asia/Dubai': fixed('Asia/Dubai', '+0400', '+04'),
};

/**
 * @param {object[]} events  rows from the events table joined with venue/user names
 * @param {{calName:string, tz:string}} opts
 */
function toIcs(events, { calName, tz }) {
  const now = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Enish//Event Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `NAME:${esc(calName)}`,
    `X-WR-CALNAME:${esc(calName)}`,
    `X-WR-TIMEZONE:${tz}`,
    // Ask clients to re-check every 15 minutes (Apple honours this; Google uses its own schedule).
    'REFRESH-INTERVAL;VALUE=DURATION:PT15M',
    'X-PUBLISHED-TTL:PT15M',
    ...(VTIMEZONES[tz] || []),
  ];
  for (const ev of events) {
    const modified = utcStamp(ev.updated_at);
    lines.push(
      'BEGIN:VEVENT',
      // Not tied to the web address, so moving to a custom domain doesn't duplicate events.
      `UID:enish-event-${ev.id}@enish-calendar`,
      `DTSTAMP:${modified || now}`,
    );
    if (modified) {
      lines.push(`LAST-MODIFIED:${modified}`);
      // Increases every time the event is edited, so calendar apps replace their copy.
      lines.push(`SEQUENCE:${Math.max(0, Math.floor(Date.parse(`${ev.updated_at.replace(' ', 'T')}Z`) / 1000) - 1.7e9)}`);
    }
    if (utcStamp(ev.created_at)) lines.push(`CREATED:${utcStamp(ev.created_at)}`);
    if (ev.all_day) {
      lines.push(`DTSTART;VALUE=DATE:${dateOnly(ev.start)}`);
      lines.push(`DTEND;VALUE=DATE:${dateOnly(nextDay(ev.end))}`); // exclusive for all-day events
    } else {
      lines.push(`DTSTART;TZID=${tz}:${stamp(ev.start)}`, `DTEND;TZID=${tz}:${stamp(ev.end)}`);
    }
    if (ev.recurrence === 'weekly' || ev.recurrence === 'monthly') {
      let rule = `RRULE:FREQ=${ev.recurrence.toUpperCase()}`;
      if (ev.recur_until) rule += `;UNTIL=${dateOnly(ev.recur_until)}T235959Z`;
      lines.push(rule);
      const ex = typeof ev.exdates === 'string' ? JSON.parse(ev.exdates || '[]') : ev.exdates || [];
      if (ex.length) {
        const time = ev.start.slice(10).replace(/[-:]/g, '') + '00';
        lines.push(
          ev.all_day
            ? `EXDATE;VALUE=DATE:${ex.map(dateOnly).join(',')}`
            : `EXDATE;TZID=${tz}:${ex.map((d) => dateOnly(d) + time).join(',')}`
        );
      }
    }
    const title = ev.status === 'tentative' ? `${ev.title} (tentative)` : ev.title;
    lines.push(`SUMMARY:${esc(title)}`);
    const desc = [
      ev.description,
      ev.ticket_url && `Tickets: ${ev.ticket_url}`,
      ev.capacity != null && `Capacity: ${ev.capacity}`,
      ev.contact && `Contact: ${ev.contact}`,
      ev.created_by_name && `Added by ${ev.created_by_name}`,
    ].filter(Boolean).join('\n\n');
    if (desc) lines.push(`DESCRIPTION:${esc(desc)}`);
    if (ev.venue_name) lines.push(`LOCATION:${esc([ev.venue_name, ev.venue_address].filter(Boolean).join(', '))}`);
    if (ev.category) lines.push(`CATEGORIES:${esc(ev.category.replace(/-/g, ' '))}`);
    lines.push(`STATUS:${ev.status === 'cancelled' ? 'CANCELLED' : ev.status === 'tentative' ? 'TENTATIVE' : 'CONFIRMED'}`);
    lines.push(`TRANSP:${ev.status === 'tentative' ? 'TRANSPARENT' : 'OPAQUE'}`);
    if (ev.ticket_url) lines.push(`URL:${ev.ticket_url}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

export { toIcs, VTIMEZONES };
