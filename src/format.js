// Human-friendly text for event details in emails (server side; no Intl time-zone maths needed
// because event times are stored as the venue's local wall-clock time).

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const parse = (s) => new Date(`${s.slice(0, 10)}T00:00Z`);
export const fmtDate = (s) => {
  const d = parse(s);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};
export const fmtTime = (s) => {
  const [h, m] = s.slice(11, 16).split(':').map(Number);
  const h12 = h % 12 || 12;
  return `${h12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h >= 12 ? 'pm' : 'am'}`;
};

export function fmtWhen(ev) {
  const sameDay = ev.start.slice(0, 10) === ev.end.slice(0, 10);
  if (ev.all_day) return sameDay ? `${fmtDate(ev.start)}, all day` : `${fmtDate(ev.start)} – ${fmtDate(ev.end)}, all day`;
  // Overnight events (ending by 6am) read as one night: "Fri 4 Dec, 9pm – 2am"
  const nextMorning = parse(ev.end) - parse(ev.start) === 864e5 && ev.end.slice(11, 16) <= '06:00';
  if (sameDay || nextMorning) return `${fmtDate(ev.start)}, ${fmtTime(ev.start)} – ${fmtTime(ev.end)}`;
  return `${fmtDate(ev.start)} ${fmtTime(ev.start)} – ${fmtDate(ev.end)} ${fmtTime(ev.end)}`;
}

export function fmtRepeat(ev) {
  if (ev.recurrence === 'none' || !ev.recurrence) return 'Does not repeat';
  const d = parse(ev.start);
  const base = ev.recurrence === 'weekly' ? `Every ${DAYS[d.getUTCDay()]}` : `Monthly on the ${d.getUTCDate()}${['th', 'st', 'nd', 'rd'][(d.getUTCDate() % 10 > 3 || [11, 12, 13].includes(d.getUTCDate())) ? 0 : d.getUTCDate() % 10]}`;
  return ev.recur_until ? `${base} until ${fmtDate(ev.recur_until)}` : base;
}

export const fmtLabel = (s) => String(s || '').replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).replace(/^Dj\b/, 'DJ');

// The rows shown for an event, in order.
export function eventRows(ev) {
  return [
    ['When', fmtWhen(ev)],
    ['Repeats', ev.recurrence !== 'none' ? fmtRepeat(ev) : null],
    ['Venue', ev.venue_name || null],
    ['Category', fmtLabel(ev.category)],
    ['Status', ev.status !== 'confirmed' ? fmtLabel(ev.status) : null],
    ['Capacity', ev.capacity != null ? String(ev.capacity) : null],
    ['Tickets', ev.ticket_url || null],
    ['Contact', ev.contact || null],
    ['Notes', ev.description || null],
  ].filter(([, v]) => v);
}

// What changed between two versions of an event: [[label, before, after], ...]
export function eventChanges(a, b) {
  const pairs = [
    ['Title', a.title, b.title],
    ['When', fmtWhen(a), fmtWhen(b)],
    ['Repeats', fmtRepeat(a), fmtRepeat(b)],
    ['Venue', a.venue_name || 'No venue', b.venue_name || 'No venue'],
    ['Category', fmtLabel(a.category), fmtLabel(b.category)],
    ['Status', fmtLabel(a.status), fmtLabel(b.status)],
    ['Capacity', a.capacity ?? '—', b.capacity ?? '—'],
    ['Tickets', a.ticket_url || '—', b.ticket_url || '—'],
    ['Contact', a.contact || '—', b.contact || '—'],
    ['Notes', a.description || '—', b.description || '—'],
  ];
  return pairs.filter(([, x, y]) => String(x) !== String(y));
}
