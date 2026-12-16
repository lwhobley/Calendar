'use strict';
(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
    return el;
  };

  // ---------- date helpers (local wall-clock strings 'YYYY-MM-DDTHH:MM') ----------
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseDay = (s) => { const [y, m, d] = s.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const startOfWeek = (d) => addDays(d, -((d.getDay() + 6) % 7)); // Monday
  const todayStr = () => ymd(new Date());
  const time = (s) => {
    const [hh, mm] = s.slice(11, 16).split(':').map(Number);
    const ampm = hh >= 12 ? 'pm' : 'am';
    const h12 = hh % 12 || 12;
    return mm ? `${h12}:${pad(mm)}${ampm}` : `${h12}${ampm}`;
  };
  const longDate = (s) => parseDay(s).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const label = (cat) => cat.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).replace(/^Dj\b/, 'DJ');

  // ---------- state ----------
  const state = {
    view: (() => { try { return localStorage.getItem('view'); } catch { return null; } })() || 'month',
    cursor: new Date(),
    venue: '',
    category: '',
    venues: [],
    config: null,
    events: [],
    editing: null, // { id, occurrence }
    selected: null, // 'YYYY-MM-DD' expanded in month view
    focusEv: null, // key of the event to highlight inside the expanded day
  };

  // ---------- api ----------
  async function api(path, opts = {}) {
    const res = await fetch(path, {
      ...opts,
      headers: { 'X-Requested-With': 'enish-calendar', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
    });
    if (res.status === 401 && path !== '/api/login' && path !== '/api/me/password' && path !== '/api/setup') {
      showSignin();
      throw new Error('Your session has ended — please sign in again');
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  let toastTimer;
  function toast(msg, warn = false) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = `toast show${warn ? ' warn' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.className = 'toast'), warn ? 6000 : 2500);
  }

  // ---------- sign in ----------
  // Shows one of the sign-in screens: 'login' | 'setup' | 'forgot' | 'token'
  function showCard(which) {
    $('#app').hidden = true;
    $('#signin').hidden = false;
    for (const id of ['login', 'setup', 'forgot', 'token']) $(`#${id}-form`).hidden = id !== which;
    $$('dialog[open]').forEach((d) => d.close());
    $(`#${which}-form input:not([hidden])`)?.focus();
  }
  function showSignin(setup = false) {
    showCard(setup ? 'setup' : 'login');
  }
  $$('#signin [data-back]').forEach((b) => b.addEventListener('click', () => { history.replaceState(null, '', location.pathname); showCard('login'); }));

  // Forgot password
  $('#forgot-btn').addEventListener('click', () => {
    $('#forgot-form [name=email]').value = $('#login-form [name=email]').value;
    $('#forgot-error').textContent = $('#forgot-ok').textContent = '';
    showCard('forgot');
  });
  $('#forgot-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#forgot-error').textContent = $('#forgot-ok').textContent = '';
    try {
      await api('/api/password-reset', { method: 'POST', body: { email: e.target.email.value } });
      $('#forgot-ok').textContent = "If that email has an account, a link is on its way. Check your inbox (and spam folder). It expires in 1 hour.";
    } catch (err) { $('#forgot-error').textContent = err.message; }
  });

  // Invite / reset links arrive as #invite=TOKEN or #reset=TOKEN
  let linkToken = null;
  async function handleLinkToken() {
    const m = /^#(invite|reset)=([\w-]+)$/.exec(location.hash);
    if (!m) return false;
    linkToken = m[2];
    $('#token-error').textContent = '';
    try {
      const t = await api('/api/token/check', { method: 'POST', body: { token: linkToken } });
      $('#token-title').textContent = t.purpose === 'invite' ? `Welcome, ${t.name}` : 'Choose a new password';
      $('#token-intro').textContent = t.purpose === 'invite'
        ? `Choose a password for ${t.email}. You'll use it to sign in from now on.`
        : `Choose a new password for ${t.email}.`;
      $('#token-form [name=username]').value = t.email;
      showCard('token');
    } catch (err) {
      showCard('login');
      $('#login-error').textContent = err.message;
      history.replaceState(null, '', location.pathname);
    }
    return true;
  }
  $('#token-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    $('#token-error').textContent = '';
    if (f.password.value !== f.confirm.value) { $('#token-error').textContent = "The two passwords don't match."; return; }
    try {
      await api('/api/token/accept', { method: 'POST', body: { token: linkToken, password: f.password.value } });
      f.reset();
      history.replaceState(null, '', location.pathname);
      await boot();
      toast("You're all set. Welcome to the calendar!");
    } catch (err) { $('#token-error').textContent = err.message; }
  });

  $('#setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    $('#setup-error').textContent = '';
    try {
      await api('/api/setup', { method: 'POST', body: { name: f.name.value, email: f.email.value, password: f.password.value } });
      f.reset();
      await boot();
    } catch (err) {
      $('#setup-error').textContent = err.message;
    }
  });

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    $('#login-error').textContent = '';
    try {
      await api('/api/login', { method: 'POST', body: { email: f.email.value, password: f.password.value } });
      f.password.value = '';
      await boot();
    } catch (err) {
      $('#login-error').textContent = err.message;
    }
  });

  async function boot() {
    const s = await api('/api/session');
    $('#forgot-btn').hidden = !s.emailEnabled;
    if (!s.user && !s.needsSetup && (await handleLinkToken())) return;
    if (!s.user) return showSignin(s.needsSetup);
    state.config = await api('/api/config');
    document.body.classList.toggle('is-admin', state.config.user.role === 'admin');
    $('#cal-name').textContent = state.config.calName;
    document.title = state.config.calName;
    $('#signin').hidden = true;
    $('#app').hidden = false;

    renderLegend();
    $('#edit-form [name=category]').replaceChildren(...state.config.categories.map((c) => h('option', { value: c }, label(c))));
    await loadVenues();
    // Links in notification emails open a specific day: /#day=YYYY-MM-DD
    const day = /^#day=(\d{4}-\d{2}-\d{2})$/.exec(location.hash)?.[1];
    if (day) {
      history.replaceState(null, '', location.pathname);
      state.view = 'month';
      state.cursor = parseDay(day);
      state.selected = day;
    }
    await refresh();
    if (day) $('.day-panel')?.scrollIntoView({ block: 'nearest' });
    if (location.hash === '#new') { history.replaceState(null, '', location.pathname); openEditor(null); }
    setupPushOnBoot().catch(() => {});
  }

  async function loadVenues() {
    state.venues = await api('/api/venues');
    const opts = (first) => [h('option', { value: '' }, first), ...state.venues.map((v) => h('option', { value: v.id }, v.name))];
    $('#venue-filter').replaceChildren(...opts('All venues'));
    $('#venue-filter').value = state.venue;
    $('#edit-form [name=venue_id]').replaceChildren(...opts('— No venue —'));
  }

  // ---------- range & loading ----------
  function visibleRange() {
    const c = state.cursor;
    if (state.view === 'month') {
      const first = new Date(c.getFullYear(), c.getMonth(), 1);
      const start = startOfWeek(first);
      return { start, end: addDays(start, 42) };
    }
    if (state.view === 'week') {
      const start = startOfWeek(c);
      return { start, end: addDays(start, 7) };
    }
    const start = new Date(c.getFullYear(), c.getMonth(), c.getDate());
    return { start, end: addDays(start, 60) };
  }

  function rangeLabel() {
    const c = state.cursor;
    if (state.view === 'month') return c.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const { start, end } = visibleRange();
    const last = addDays(end, -1);
    const o = { day: 'numeric', month: 'short' };
    return `${start.toLocaleDateString(undefined, o)} – ${last.toLocaleDateString(undefined, { ...o, year: 'numeric' })}`;
  }

  let loadSeq = 0;
  async function refresh() {
    const seq = ++loadSeq;
    const { start, end } = visibleRange();
    const q = new URLSearchParams({ from: ymd(start), to: ymd(end) });
    if (state.venue) q.set('venue', state.venue);
    if (state.category) q.set('category', state.category);
    $('#range-label').textContent = rangeLabel();
    $$('.seg button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === state.view)));
    try {
      const events = await api(`/api/events?${q}`);
      if (seq !== loadSeq) return;
      state.events = events;
      render();
    } catch (err) {
      toast(err.message, true);
    }
  }

  // Each category has its own colour and icon; the venue shows as a small coloured dot.
  const CATS = {
    'live-music': { color: '#7c3aed', icon: '🎷' },
    'dj-night': { color: '#db2777', icon: '🎧' },
    brunch: { color: '#d97706', icon: '🥂' },
    dining: { color: '#dc2626', icon: '🍽️' },
    'private-hire': { color: '#0284c7', icon: '🔑' },
    sports: { color: '#16a34a', icon: '⚽' },
    cultural: { color: '#ea580c', icon: '🥁' },
    staff: { color: '#475569', icon: '👥' },
    other: { color: '#0d9488', icon: '✨' },
  };
  const cat = (c) => CATS[c] || CATS.other;
  const colorOf = (ev) => cat(ev.category).color;
  const venueDot = (ev) => (ev.venue_name ? h('span', { class: 'vdot', style: `--v:${ev.venue_color || 'var(--accent)'}`, title: ev.venue_name }) : null);

  function chip(ev, { showTime = true, inert = false, onpick = null } = {}) {
    return h(inert ? 'span' : 'button', {
      type: inert ? null : 'button',
      class: `chip ${ev.status}${state.focusEv === `${ev.id}:${ev.occurrence}` ? ' focused' : ''}`,
      style: `--c:${colorOf(ev)}`,
      title: `${ev.title}${ev.venue_name ? ` — ${ev.venue_name}` : ''}`,
      onclick: (e) => { e.stopPropagation(); (onpick || (() => openDetail(ev)))(); },
    },
    h('span', { class: 'e', 'aria-hidden': 'true' }, cat(ev.category).icon),
    showTime && !ev.all_day ? h('span', { class: 't' }, time(ev.start)) : null,
    h('span', { class: 'n' }, ev.title));
  }

  // Events on a given day. Multi-day events appear on each day they span, except that a late
  // night running past midnight (finishing by 6am) stays on the night it started.
  const NIGHT_CUTOFF = '06:00';
  function eventsOn(dayStr) {
    const dayStart = `${dayStr}T00:00`;
    const dayEnd = `${ymd(addDays(parseDay(dayStr), 1))}T00:00`;
    return state.events.filter((ev) => ev.start < dayEnd && (ev.start >= dayStart || ev.end > `${dayStr}T${NIGHT_CUTOFF}`));
  }

  // ---------- views ----------
  function render() {
    const view = $('#view');
    if (state.view === 'month') view.replaceChildren(renderMonth());
    else if (state.view === 'week') view.replaceChildren(renderWeek());
    else view.replaceChildren(renderList());
  }

  const evKey = (ev) => `${ev.id}:${ev.occurrence}`;

  async function selectDay(ds, focus = null) {
    const same = state.selected === ds && !focus;
    state.selected = same ? null : ds;
    state.focusEv = same ? null : focus;
    // Picking a greyed-out day from the neighbouring month moves the calendar there.
    const d = parseDay(ds);
    if (!same && d.getMonth() !== state.cursor.getMonth()) {
      state.cursor = new Date(d.getFullYear(), d.getMonth(), 1);
      await refresh();
    } else render();
    const panel = $('.day-panel');
    if (panel) {
      const target = (state.focusEv && $(`[data-key="${state.focusEv}"]`, panel)) || panel;
      target.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
    $(`.cell[data-day="${ds}"]`)?.focus({ preventScroll: true });
  }

  function renderMonth() {
    const { start } = visibleRange();
    const month = state.cursor.getMonth();
    const today = todayStr();
    const dows = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    // One cell is in the Tab order (roving focus): the expanded day, else today, else the 1st.
    const firstOfMonth = ymd(new Date(state.cursor.getFullYear(), month, 1));
    const todayVisible = parseDay(today).getMonth() === month && parseDay(today).getFullYear() === state.cursor.getFullYear();
    const tabDay = state.selected || (todayVisible ? today : firstOfMonth);
    const cells = [];
    for (let i = 0; i < 42; i++) {
      const d = addDays(start, i);
      const ds = ymd(d);
      const evs = eventsOn(ds);
      const max = 3;
      const sel = ds === state.selected;
      cells.push(h('div', {
        class: `cell${[0, 5, 6].includes(d.getDay()) ? ' weekend' : ''}${d.getMonth() !== month ? ' other' : ''}${ds === today ? ' today' : ''}${sel ? ' selected' : ''}${evs.length ? ' has-events' : ''}`,
        'data-day': ds,
        role: 'button',
        tabindex: ds === tabDay ? '0' : '-1',
        'aria-expanded': String(sel),
        'aria-label': `${longDate(ds)}, ${evs.length ? `${evs.length} event${evs.length > 1 ? 's' : ''}` : 'no events'}`,
        onclick: () => selectDay(ds),
        onkeydown: (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectDay(ds); }
        },
      },
      h('span', { class: 'num' }, d.getDate()),
      evs.slice(0, max).map((ev) => chip(ev, { inert: true, onpick: () => selectDay(ds, evKey(ev)) })),
      evs.length > max ? h('span', { class: 'more' }, `+${evs.length - max}`, h('span', { class: 'more-word' }, ' more')) : null));

      // After the last cell of the week that holds the selected day, insert the expanded panel.
      if (i % 7 === 6 && state.selected) {
        const weekDays = Array.from({ length: 7 }, (_, k) => ymd(addDays(start, i - 6 + k)));
        if (weekDays.includes(state.selected)) cells.push(renderDayPanel(state.selected, weekDays.indexOf(state.selected)));
      }
    }
    return h('div', { class: 'month' },
      h('div', { class: 'dow' }, dows.map((x) => h('div', {}, x))),
      h('div', { class: 'weeks' }, cells));
  }

  function renderDayPanel(ds, col) {
    const evs = eventsOn(ds);
    return h('section', { class: 'day-panel', style: `--col:${col}`, 'aria-label': `Events on ${longDate(ds)}` },
      h('header', { class: 'day-panel-head' },
        h('div', {},
          h('h3', {}, longDate(ds)),
          h('p', { class: 'muted small' }, evs.length ? `${evs.length} event${evs.length > 1 ? 's' : ''}` : 'Nothing booked yet')),
        h('div', { class: 'day-panel-actions' },
          h('button', { type: 'button', class: 'btn primary', onclick: () => openEditor(null, ds) }, '+ Add event'),
          h('button', { type: 'button', class: 'btn icon', 'aria-label': 'Close', title: 'Close (Esc)', onclick: () => selectDay(ds) }, '×'))),
      evs.length
        ? h('div', { class: 'day-panel-list' }, evs.map((ev) => h('article', {
          class: `event-card ${ev.status}${state.focusEv === evKey(ev) ? ' focused' : ''}`,
          'data-key': evKey(ev),
          style: `--c:${colorOf(ev)}`,
        },
        h('div', { class: 'card-band' },
          h('span', { class: 'card-icon', 'aria-hidden': 'true' }, cat(ev.category).icon),
          h('div', { class: 'card-head' },
            h('span', { class: 'card-cat' }, label(ev.category)),
            h('h4', {}, ev.title, ev.status !== 'confirmed' ? h('span', { class: `badge ${ev.status}` }, ev.status) : null),
            h('span', { class: 'card-time' }, ev.all_day ? 'All day' : `${time(ev.start)} – ${time(ev.end)}`, ev.venue_name ? h('span', {}, ' · ', venueDot(ev), ev.venue_name) : null))),
        h('div', { class: 'card-body' }, ...eventDetails(ev)),
        h('div', { class: 'card-actions' },
          h('button', { type: 'button', class: 'btn ghost', onclick: () => editEvent(ev) }, 'Edit'),
          h('button', { type: 'button', class: 'btn danger', onclick: () => deleteEvent(ev) }, 'Delete')))))
        : h('div', { class: 'day-panel-empty muted' }, 'No events on this day.'));
  }

  function renderWeek() {
    const { start } = visibleRange();
    const today = todayStr();
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(start, i);
      const ds = ymd(d);
      const evs = eventsOn(ds);
      days.push(h('section', { class: `day${ds === today ? ' today' : ''}${[0, 5, 6].includes(d.getDay()) ? ' weekend' : ''}` },
        h('h4', {}, d.toLocaleDateString(undefined, { weekday: 'short' }), h('b', {}, d.getDate())),
        evs.length ? evs.map((ev) => {
          const c = chip(ev, { showTime: false });
          c.insertBefore(h('span', { class: 't' }, ev.all_day ? 'All day' : `${time(ev.start)} – ${time(ev.end)}`), c.querySelector('.n'));
          if (ev.venue_name) c.append(h('span', { class: 't' }, venueDot(ev), ev.venue_name));
          return c;
        }) : null,
        h('button', { type: 'button', class: 'more', onclick: () => openEditor(null, ds) }, '+ Add')));
    }
    return h('div', { class: 'week' }, days);
  }

  function renderList() {
    if (!state.events.length) {
      return h('div', { class: 'empty' }, 'Nothing scheduled in the next 60 days.', h('br'),
        h('button', { type: 'button', class: 'btn primary', style: 'margin-top:12px', onclick: () => openEditor(null, ymd(state.cursor)) }, '+ Add an event'));
    }
    const groups = new Map();
    for (const ev of state.events) {
      const k = ev.start.slice(0, 10);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(ev);
    }
    const today = todayStr();
    return h('div', { class: 'list' }, [...groups].map(([day, evs]) => {
      const d = parseDay(day);
      return h('section', { class: `list-day${day === today ? ' today' : ''}` },
        h('div', { class: 'date-tile', 'aria-hidden': 'true' },
          h('span', { class: 'dt-dow' }, d.toLocaleDateString(undefined, { weekday: 'short' })),
          h('span', { class: 'dt-num' }, d.getDate()),
          h('span', { class: 'dt-mon' }, d.toLocaleDateString(undefined, { month: 'short' }))),
        h('div', { class: 'list-items' },
          h('h3', { class: 'sr-only' }, longDate(day)),
          evs.map((ev) => h('button', { type: 'button', class: `item ${ev.status}`, style: `--c:${colorOf(ev)}`, onclick: () => openDetail(ev) },
            h('span', { class: 'item-icon', 'aria-hidden': 'true' }, cat(ev.category).icon),
            h('div', { class: 'what' },
              h('b', {}, ev.title),
              ev.status !== 'confirmed' ? h('span', { class: `badge ${ev.status}` }, ev.status) : null,
              h('div', { class: 'meta' },
                h('span', { class: 'when' }, ev.all_day ? 'All day' : `${time(ev.start)} – ${time(ev.end)}`),
                ev.venue_name ? h('span', {}, venueDot(ev), ev.venue_name) : null,
                h('span', { class: 'cat-tag' }, label(ev.category)),
                ev.recurrence !== 'none' ? h('span', {}, `↻ ${ev.recurrence}`) : null))))));
    }));
  }

  // ---------- detail ----------
  let detailEv = null;
  function eventDetails(ev) {
    const row = (k, v) => (v ? h('div', { class: 'detail-row' }, h('span', { class: 'k' }, k), h('span', {}, v)) : null);
    const when = ev.all_day
      ? (ev.start.slice(0, 10) === ev.end.slice(0, 10) ? `${longDate(ev.start)} (all day)` : `${longDate(ev.start)} – ${longDate(ev.end)}`)
      : ev.start.slice(0, 10) === ev.end.slice(0, 10)
        ? `${longDate(ev.start)}, ${time(ev.start)} – ${time(ev.end)}`
        : `${longDate(ev.start)} ${time(ev.start)} – ${longDate(ev.end)} ${time(ev.end)}`;
    const audit = [
      ev.created_by_name ? `Added by ${ev.created_by_name}` : null,
      ev.updated_by_name && ev.updated_at !== ev.created_at ? `last edited by ${ev.updated_by_name}` : null,
    ].filter(Boolean).join(', ');
    return [
      row('When', when),
      row('Repeats', ev.recurrence !== 'none' ? `${label(ev.recurrence)}${ev.recur_until ? ` until ${longDate(ev.recur_until)}` : ''}` : null),
      row('Venue', ev.venue_name ? h('span', {}, venueDot(ev), ev.venue_name, ev.venue_address ? ` — ${ev.venue_address}` : '') : null),
      row('Category', h('span', { class: 'cat-tag', style: `--c:${colorOf(ev)}` }, `${cat(ev.category).icon} ${label(ev.category)}`)),
      row('Capacity', ev.capacity != null ? String(ev.capacity) : null),
      row('Tickets', ev.ticket_url ? h('a', { href: ev.ticket_url, target: '_blank', rel: 'noopener noreferrer' }, ev.ticket_url) : null),
      row('Contact', ev.contact),
      h('div', { class: 'detail-desc' }, ev.description || ''),
      audit ? h('p', { class: 'muted small' }, audit) : null,
    ].filter(Boolean);
  }

  function openDetail(ev) {
    detailEv = ev;
    $('#detail-dlg').style.setProperty('--c', colorOf(ev));
    $('#detail-body').replaceChildren(
      h('div', { class: 'detail-band' }, h('span', { class: 'card-icon', 'aria-hidden': 'true' }, cat(ev.category).icon), h('span', { class: 'card-cat' }, label(ev.category))),
      h('h3', { class: 'detail-title' }, ev.title, ev.status !== 'confirmed' ? h('span', { class: `badge ${ev.status}` }, ev.status) : null),
      ...eventDetails(ev));
    $('#detail-dlg').showModal();
  }

  async function editEvent(ev) {
    try {
      openEditor(await api(`/api/events/${ev.id}`));
    } catch (err) { toast(err.message, true); }
  }

  $('#detail-edit').addEventListener('click', () => { $('#detail-dlg').close(); editEvent(detailEv); });
  $('#detail-delete').addEventListener('click', () => deleteEvent(detailEv));

  async function deleteEvent(ev) {
    let path = `/api/events/${ev.id}`;
    if (ev.recurrence !== 'none') {
      const onlyThis = confirm(`"${ev.title}" repeats.\n\nOK = remove only ${longDate(ev.occurrence)}\nCancel = choose whether to delete the whole series`);
      if (onlyThis) path += `?occurrence=${ev.occurrence}`;
      else if (!confirm(`Delete every occurrence of "${ev.title}"? This can't be undone.`)) return;
    } else if (!confirm(`Delete "${ev.title}"? This can't be undone.`)) return;
    try {
      await api(path, { method: 'DELETE' });
      if ($('#detail-dlg').open) $('#detail-dlg').close();
      toast('Deleted');
      refresh();
    } catch (err) { toast(err.message, true); }
  }

  // ---------- editor ----------
  const form = $('#edit-form');
  const syncFormState = () => {
    const allDay = form.all_day.checked;
    for (const name of ['start', 'end']) {
      const input = form[name];
      const v = input.value;
      input.type = allDay ? 'date' : 'datetime-local';
      if (v) input.value = allDay ? v.slice(0, 10) : (v.length === 10 ? `${v}T${name === 'start' ? '19:00' : '23:00'}` : v);
    }
    $$('.recur-only', form).forEach((el) => (el.style.display = form.recurrence.value === 'none' ? 'none' : ''));
  };
  form.all_day.addEventListener('change', syncFormState);
  form.recurrence.addEventListener('change', syncFormState);
  // Keep end after start when start moves.
  form.start.addEventListener('change', () => {
    if (form.end.value && form.end.value <= form.start.value) {
      if (form.all_day.checked) form.end.value = form.start.value;
      else {
        const d = new Date(form.start.value);
        d.setHours(d.getHours() + 3);
        form.end.value = `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
      }
    }
  });

  function openEditor(ev, day) {
    state.editing = ev;
    form.reset();
    $('#edit-error').textContent = '';
    $('#edit-title').textContent = ev ? 'Edit event' : 'New event';
    const d = day || todayStr();
    const v = ev || {
      title: '', venue_id: state.venue || (state.venues.length === 1 ? state.venues[0].id : ''), category: state.category || 'other',
      all_day: false, start: `${d}T19:00`, end: `${d}T23:00`, recurrence: 'none', recur_until: '',
      status: 'confirmed', description: '', ticket_url: '', capacity: '', contact: '',
    };
    form.all_day.checked = !!v.all_day;
    form.start.type = form.end.type = v.all_day ? 'date' : 'datetime-local';
    for (const k of ['title', 'venue_id', 'category', 'recurrence', 'recur_until', 'status', 'description', 'ticket_url', 'capacity', 'contact']) {
      form[k].value = v[k] ?? '';
    }
    form.start.value = v.all_day ? v.start.slice(0, 10) : v.start;
    form.end.value = v.all_day ? v.end.slice(0, 10) : v.end;
    syncFormState();
    $('#edit-dlg').showModal();
    form.title.focus();
  }

  $('#new-btn').addEventListener('click', () => openEditor(null, state.view === 'month' ? null : ymd(state.cursor)));

  form.addEventListener('submit', async (e) => {
    if (e.submitter?.value !== 'save') return; // cancel closes the dialog
    e.preventDefault();
    if (!form.reportValidity()) return;
    const body = {
      title: form.title.value,
      venue_id: form.venue_id.value || null,
      category: form.category.value,
      all_day: form.all_day.checked,
      start: form.start.value,
      end: form.end.value,
      recurrence: form.recurrence.value,
      recur_until: form.recur_until.value || null,
      status: form.status.value,
      description: form.description.value,
      ticket_url: form.ticket_url.value,
      capacity: form.capacity.value,
      contact: form.contact.value,
      exdates: state.editing?.exdates || [],
    };
    const btn = $('#edit-save');
    btn.disabled = true;
    try {
      const r = state.editing
        ? await api(`/api/events/${state.editing.id}`, { method: 'PUT', body })
        : await api('/api/events', { method: 'POST', body });
      $('#edit-dlg').close();
      if (r.conflicts?.length) {
        const c = r.conflicts[0];
        toast(`Saved, but it overlaps with "${c.title}" (${longDate(c.start)} ${time(c.start)})${r.conflicts.length > 1 ? ` and ${r.conflicts.length - 1} more` : ''} at the same venue`, true);
      } else toast('Saved');
      refresh();
    } catch (err) {
      $('#edit-error').textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  // ---------- venues ----------
  function renderVenues() {
    $('#venue-list').replaceChildren(...state.venues.map((v) => h('li', {},
      h('input', {
        type: 'color', value: v.color, 'aria-label': `Colour for ${v.name}`,
        onchange: async (e) => {
          try { await api(`/api/venues/${v.id}`, { method: 'PUT', body: { ...v, color: e.target.value } }); await loadVenues(); refresh(); } catch (err) { toast(err.message, true); }
        },
      }),
      h('div', { class: 'grow' }, h('div', {}, v.name), v.address ? h('div', { class: 'addr' }, v.address) : null),
      h('button', {
        type: 'button', class: 'btn danger small-btn', style: 'margin:0',
        onclick: async () => {
          if (!confirm(`Remove venue "${v.name}"? Its events stay on the calendar without a venue.`)) return;
          try { await api(`/api/venues/${v.id}`, { method: 'DELETE' }); await loadVenues(); renderVenues(); refresh(); } catch (err) { toast(err.message, true); }
        },
      }, 'Remove'))));
  }
  $('#venues-btn').addEventListener('click', () => { $('#venue-error').textContent = ''; renderVenues(); $('#venues-dlg').showModal(); });
  $('#venue-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    $('#venue-error').textContent = '';
    try {
      await api('/api/venues', { method: 'POST', body: { name: f.name.value, address: f.address.value, color: f.color.value } });
      f.reset();
      await loadVenues();
      renderVenues();
    } catch (err) { $('#venue-error').textContent = err.message; }
  });

  // ---------- account ----------
  $('#account-btn').addEventListener('click', () => {
    const u = state.config.user;
    $('#account-who').textContent = `${u.name} · ${u.email} · ${u.role === 'admin' ? 'Admin' : 'Manager'}`;
    $('#pw-error').textContent = '';
    $('#notify-events').checked = state.config.notifyEvents;
    $('#notify-note').textContent = state.config.emailEnabled ? '' : "Email isn't switched on for the calendar yet, so nothing is sent for now.";
    renderPushStatus();
    $('#account-dlg').showModal();
  });
  // ---------- phone notifications (Web Push via the installed app) ----------
  const ua = navigator.userAgent;
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const swReady = 'serviceWorker' in navigator
    ? navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).catch(() => null)
    : Promise.resolve(null);
  const deviceName = () => (isIOS ? (/iPad/.test(ua) ? 'iPad' : 'iPhone') : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Browser');
  const keyBytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

  async function currentSub() {
    if (!pushSupported) return null;
    const reg = await swReady;
    return reg ? reg.pushManager.getSubscription() : null;
  }
  // 'on' | 'off' | 'blocked' | 'ios-install' | 'unsupported'
  async function pushState() {
    if (isIOS && !isStandalone) return 'ios-install';
    if (!pushSupported) return 'unsupported';
    if (Notification.permission === 'denied') return 'blocked';
    return (await currentSub()) && Notification.permission === 'granted' ? 'on' : 'off';
  }
  async function enablePush() {
    if (isIOS && !isStandalone) { showInstallHelp(); return false; }
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast(perm === 'denied' ? 'Notifications are blocked for this site. Allow them in your browser or phone settings.' : 'Notifications were not turned on', true); return false; }
    const reg = await swReady;
    if (!reg) { toast("This browser can't receive notifications", true); return false; }
    const { publicKey } = await api('/api/push/config');
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    try {
      await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON(), device: deviceName() } });
    } catch (err) {
      await sub.unsubscribe().catch(() => {}); // keep the browser and server in step
      throw err;
    }
    lsSet('push-nudge', 'done');
    toast("Notifications are on. You'll get an alert when events are added or changed.");
    return true;
  }
  async function disablePush() {
    const sub = await currentSub();
    if (sub) {
      await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
      await sub.unsubscribe();
    }
    toast('Notifications turned off on this device');
  }
  function showInstallHelp() {
    alert('To get notifications on iPhone or iPad:\n\n1. Open enishcalender.tech in Safari.\n2. Tap the Share button, then "Add to Home Screen".\n3. Open Enish Events from your Home Screen and sign in.\n4. Tap the notifications prompt (or Account → Turn on).');
  }
  async function renderPushStatus() {
    const s = await pushState();
    const text = {
      on: 'On. This device gets an alert whenever an event is added or changed.',
      off: 'Off. Turn on to get an alert on this device when events are added or changed.',
      blocked: 'Blocked. Notifications for this site are turned off in your browser or phone settings. Allow them there, then come back.',
      'ios-install': 'On iPhone and iPad, add Enish Events to your Home Screen first (Share → Add to Home Screen), then open it from there to turn notifications on.',
      unsupported: "This browser can't receive notifications. Try Chrome, Edge, Firefox or Safari.",
    }[s];
    $('#push-status').textContent = text;
    $('#push-on').hidden = !(s === 'off' || s === 'ios-install');
    $('#push-on').textContent = s === 'ios-install' ? 'How to add it' : 'Turn on';
    $('#push-test').hidden = $('#push-off').hidden = s !== 'on';
  }
  $('#push-on').addEventListener('click', async () => { try { await enablePush(); } catch (err) { toast(err.message, true); } renderPushStatus(); });
  $('#push-off').addEventListener('click', async () => { try { await disablePush(); } catch (err) { toast(err.message, true); } renderPushStatus(); });
  $('#push-test').addEventListener('click', async () => {
    try {
      const r = await api('/api/push/test', { method: 'POST', body: {} });
      toast(r.sent ? `Test sent to ${r.sent} device${r.sent > 1 ? 's' : ''}. It should arrive in a few seconds.` : "The test couldn't be delivered. Try turning notifications off and on again.", !r.sent);
    } catch (err) { toast(err.message, true); }
  });

  // After sign-in: keep this device's subscription registered, and offer notifications once.
  async function setupPushOnBoot() {
    const s = await pushState();
    if (s === 'on') {
      const sub = await currentSub();
      api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON(), device: deviceName() } }).catch(() => {});
      return;
    }
    const dismissed = lsGet('push-nudge');
    const isPhone = isIOS || /Android|Mobi/.test(ua);
    if (dismissed || !(s === 'off' || (s === 'ios-install' && isPhone))) return;
    $('#push-nudge-text').textContent = s === 'ios-install'
      ? 'Get an alert on this iPhone when events are added: add Enish Events to your Home Screen (Share → Add to Home Screen).'
      : 'Get an alert on this device whenever an event is added or changed.';
    $('#push-nudge-on').textContent = s === 'ios-install' ? 'Show me how' : 'Turn on';
    $('#push-nudge').hidden = false;
  }
  $('#push-nudge-on').addEventListener('click', async () => {
    try { if (await enablePush()) $('#push-nudge').hidden = true; } catch (err) { toast(err.message, true); }
  });
  $('#push-nudge-close').addEventListener('click', () => { $('#push-nudge').hidden = true; lsSet('push-nudge', 'dismissed'); });
  navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.type === 'open') location.href = e.data.url; });

  $('#notify-events').addEventListener('change', async (e) => {
    try {
      const r = await api('/api/me/prefs', { method: 'PUT', body: { notifyEvents: e.target.checked } });
      state.config.notifyEvents = r.notifyEvents;
      toast(r.notifyEvents ? "You'll get an email when events change" : 'Event emails turned off');
    } catch (err) { e.target.checked = !e.target.checked; toast(err.message, true); }
  });

  // ---------- sync to iPhone / Google / Outlook ----------
  function feedUrl(token) {
    const venue = $('#sync-venue').value;
    return `${location.origin}/calendar/${token}.ics${venue ? `?venue=${encodeURIComponent(venue)}` : ''}`;
  }
  function updateSyncLinks() {
    const https = feedUrl(state.config.feedToken);
    const webcal = https.replace(/^https?:/, 'webcal:');
    const venue = state.venues.find((v) => String(v.id) === $('#sync-venue').value);
    const name = [state.config.calName, venue?.name].filter(Boolean).join(' – ');
    $('#feed-url').value = https;
    $('#sync-apple').href = webcal;
    $('#sync-google').href = `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`;
    $('#sync-outlook').href = `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(https)}&name=${encodeURIComponent(name)}`;
  }
  $('#sync-btn').addEventListener('click', () => {
    const sel = $('#sync-venue');
    const keep = sel.value;
    sel.replaceChildren(h('option', { value: '' }, 'All venues'), ...state.venues.map((v) => h('option', { value: v.id }, `Only ${v.name}`)));
    sel.value = state.venues.some((v) => String(v.id) === keep) ? keep : '';
    updateSyncLinks();
    $('#sync-dlg').showModal();
  });
  $('#sync-venue').addEventListener('change', updateSyncLinks);
  $('#feed-copy').addEventListener('click', async () => {
    const input = $('#feed-url');
    try { await navigator.clipboard.writeText(input.value); } catch { input.select(); document.execCommand('copy'); }
    toast('Link copied');
  });
  $('#feed-reset').addEventListener('click', async () => {
    if (!confirm('Reset your calendar link? Calendar apps using the old link will stop updating until you add the new one.')) return;
    try {
      const r = await api('/api/me/feed-token', { method: 'POST', body: {} });
      state.config.feedToken = r.feedToken;
      updateSyncLinks();
      toast('New link created. Add it to your calendar apps again.');
    } catch (err) { toast(err.message, true); }
  });
  $('#pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    $('#pw-error').textContent = '';
    try {
      await api('/api/me/password', { method: 'POST', body: { current: f.current.value, next: f.next.value } });
      f.reset();
      toast('Password updated — other devices have been signed out');
    } catch (err) { $('#pw-error').textContent = err.message; }
  });
  $('#logout-btn').addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST', body: {} }).catch(() => {});
    showSignin();
  });

  // ---------- staff (admin) ----------
  // When email isn't set up (or fails), show the link so the admin can text it instead.
  const copyLink = async (link) => {
    try { await navigator.clipboard.writeText(link); return true; } catch { return false; }
  };
  function showInviteResults(results) {
    const box = $('#invite-results');
    box.hidden = false;
    box.replaceChildren(...results.map((r) => h('div', { class: `invite-row ${r.sent ? 'ok' : 'manual'}` },
      h('span', {}, r.sent ? '✅' : '🔗'),
      h('div', { class: 'grow' },
        h('b', {}, r.name), ' ',
        h('span', { class: 'muted small' }, r.sent ? `emailed to ${r.email}` : r.error ? `email failed: ${r.error}. Send them this link instead:` : `send them this link (valid 7 days):`),
        r.link ? h('div', { class: 'copy-row' }, h('input', { readonly: true, value: r.link, 'aria-label': `Sign-in link for ${r.name}` }),
          h('button', { type: 'button', class: 'btn ghost', onclick: async (e) => { if (await copyLink(r.link)) { e.target.textContent = 'Copied'; } } }, 'Copy')) : null))));
  }
  async function sendInvite(u) {
    try {
      const r = await api(`/api/users/${u.id}/invite`, { method: 'POST', body: {} });
      if (r.sent) toast(`Sign-in link emailed to ${u.name}`);
      showInviteResults([{ ...u, ...r }]);
    } catch (err) { toast(err.message, true); }
  }

  async function renderStaff() {
    const users = await api('/api/users');
    const me = state.config.user;
    const others = users.filter((u) => u.id !== me.id).length;
    $('#invite-all-text').textContent = state.config.emailEnabled
      ? `Send each of the other ${others} staff a personal link to set their password and sign in.`
      : `Email isn't set up yet, so this creates a personal sign-in link for each of the other ${others} staff to copy and send them yourself.`;
    $('#invite-all-btn').textContent = state.config.emailEnabled ? 'Email everyone a sign-in link' : 'Create sign-in links for everyone';
    $('#invite-all-btn').disabled = others === 0;
    $('#staff-list').replaceChildren(...users.map((u) => h('li', {},
      h('div', { class: 'grow' }, h('div', {}, u.name, u.role === 'admin' ? h('span', { class: 'badge' }, 'admin') : null), h('div', { class: 'addr' }, u.email)),
      u.id === me.id ? null : h('button', {
        type: 'button', class: 'btn ghost small-btn', style: 'margin:0',
        onclick: () => sendInvite(u),
      }, state.config.emailEnabled ? 'Email link' : 'Get link'),
      h('button', {
        type: 'button', class: 'btn ghost small-btn', style: 'margin:0',
        onclick: async () => {
          const pw = prompt(`New temporary password for ${u.name} (10+ characters):`);
          if (!pw) return;
          try { await api(`/api/users/${u.id}`, { method: 'PUT', body: { password: pw } }); toast(`Password reset for ${u.name}`); } catch (err) { toast(err.message, true); }
        },
      }, 'Reset password'),
      u.id === me.id ? null : h('button', {
        type: 'button', class: 'btn danger small-btn', style: 'margin:0',
        onclick: async () => {
          if (!confirm(`Remove ${u.name}'s access? Their events stay on the calendar.`)) return;
          try { await api(`/api/users/${u.id}`, { method: 'DELETE' }); renderStaff(); } catch (err) { toast(err.message, true); }
        },
      }, 'Remove'))));
  }
  $('#staff-btn').addEventListener('click', async () => {
    $('#staff-error').textContent = '';
    $('#invite-results').hidden = true;
    try { await renderStaff(); $('#staff-dlg').showModal(); } catch (err) { toast(err.message, true); }
  });
  $('#invite-all-btn').addEventListener('click', async (e) => {
    const n = $('#staff-list').children.length - 1;
    if (!confirm(state.config.emailEnabled
      ? `Email a new sign-in link to ${n} staff member${n === 1 ? '' : 's'}? Any earlier invite links stop working.`
      : `Create a new sign-in link for ${n} staff member${n === 1 ? '' : 's'}? Any earlier invite links stop working.`)) return;
    e.target.disabled = true;
    try {
      const { results } = await api('/api/users/invite-all', { method: 'POST', body: {} });
      showInviteResults(results);
      const sent = results.filter((r) => r.sent).length;
      if (state.config.emailEnabled) toast(`Emailed ${sent} of ${results.length}`, sent < results.length);
    } catch (err) { toast(err.message, true); } finally { e.target.disabled = false; }
  });
  $('#staff-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    $('#staff-error').textContent = '';
    try {
      const u = await api('/api/users', { method: 'POST', body: { name: f.name.value, email: f.email.value, password: f.password.value || undefined, role: f.role.value } });
      if (!u.invite) toast(`Account created for ${u.name}. Share their password with them privately.`);
      else if (u.invite.sent) toast(`Invite emailed to ${u.name}`);
      else showInviteResults([{ ...u, ...u.invite }]);
      f.reset();
      renderStaff();
    } catch (err) { $('#staff-error').textContent = err.message; }
  });

  // ---------- toolbar ----------
  const saveView = () => { try { localStorage.setItem('view', state.view); } catch { /* private mode */ } };
  function shift(dir) {
    const c = new Date(state.cursor);
    if (state.view === 'month') { c.setDate(1); c.setMonth(c.getMonth() + dir); }
    else if (state.view === 'week') c.setDate(c.getDate() + 7 * dir);
    else c.setDate(c.getDate() + 30 * dir);
    state.cursor = c;
    state.selected = state.focusEv = null;
    refresh();
  }
  $('#prev').addEventListener('click', () => shift(-1));
  $('#next').addEventListener('click', () => shift(1));
  $('#today').addEventListener('click', () => {
    state.cursor = new Date();
    if (state.view === 'month') selectDay(todayStr()); else refresh();
  });
  $$('.seg button').forEach((b) => b.addEventListener('click', () => { state.view = b.dataset.view; saveView(); refresh(); }));
  $('#venue-filter').addEventListener('change', (e) => { state.venue = e.target.value; refresh(); });
  function renderLegend() {
    const pill = (value, text, icon, color) => h('button', {
      type: 'button', class: 'pill', style: color ? `--c:${color}` : null,
      'aria-pressed': String(state.category === value),
      onclick: () => { state.category = state.category === value && value ? '' : value; renderLegend(); refresh(); },
    }, icon ? h('span', { 'aria-hidden': 'true' }, icon) : null, text);
    $('#legend').replaceChildren(
      pill('', 'All', '🌈', null),
      ...state.config.categories.map((c) => pill(c, label(c), cat(c).icon, cat(c).color)));
  }
  $$('dialog [data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  document.addEventListener('keydown', (e) => {
    if ($('dialog[open]') || $('#app').hidden || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName)) return;
    if (state.view === 'month' && state.selected && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Escape'].includes(e.key)) {
      e.preventDefault();
      if (e.key === 'Escape') return selectDay(state.selected);
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      return selectDay(ymd(addDays(parseDay(state.selected), step)));
    }
    if (e.key === 'ArrowLeft') shift(-1);
    else if (e.key === 'ArrowRight') shift(1);
    else if (e.key === 't') { state.cursor = new Date(); refresh(); }
    else if (e.key === 'n') { e.preventDefault(); openEditor(null); }
  });
  // Pick up changes other managers make while this tab is open.
  setInterval(() => { if (!document.hidden && !$('#app').hidden && !$('dialog[open]')) refresh(); }, 60e3);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('#app').hidden) refresh(); });

  if (!['month', 'week', 'list'].includes(state.view)) state.view = 'month';
  boot().catch((err) => { showSignin(); $('#login-error').textContent = err.message; });
})();
