// S2 Announcements and Calendar pages (owner: Youssef Mostafa).
import { el, clear, fill, card, table, pill, act, formValues, cairoToday, thisMonth, select, fmtTime, toast } from './ui.js';

const OWNER = 'S2 · Announcements and Calendar · Youssef Mostafa';
const toIso = (local) => (local ? new Date(local).toISOString() : undefined);

// ---------------- announcements ----------------
async function announcements(root, ctx) {
  const isTeacher = ctx.me.role === 'teacher';
  const list = el('div');
  const detail = el('div');
  const q = el('input', { type: 'search', placeholder: 'Keyword search', maxlength: 50 });

  async function load() {
    const params = new URLSearchParams();
    if (q.value.trim().length >= 2) params.set('q', q.value.trim());
    const data = await ctx.api('GET', `/api/announcements?${params}`);
    const rows = data.items.map((a) => {
      const actions = el('div', { class: 'row' });
      if (isTeacher) {
        if (a.status === 'Draft' || a.status === 'Scheduled') {
          actions.append(el('button', { class: 'btn small ok', type: 'button', text: 'Publish now', onclick: (e) => act(e.target, async () => { await ctx.api('POST', `/api/announcements/${a.id}/publish`); await load(); }, 'Published.') }));
          actions.append(el('button', { class: 'btn small bad', type: 'button', text: 'Delete', onclick: (e) => act(e.target, async () => { await ctx.api('DELETE', `/api/announcements/${a.id}`); await load(); }, 'Deleted.') }));
        }
        if (a.status === 'Draft') {
          actions.append(el('button', { class: 'btn small ghost', type: 'button', text: 'Schedule', onclick: () => scheduleForm(a) }));
        }
        if (a.status === 'Published' || a.status === 'Expired') {
          actions.append(el('button', { class: 'btn small ghost', type: 'button', text: 'Read receipts', onclick: (e) => act(e.target, () => receipts(a)) }));
        }
      } else {
        if (!a.readAt) actions.append(el('button', { class: 'btn small', type: 'button', text: 'Mark as read', onclick: (e) => act(e.target, async () => { await ctx.api('POST', `/api/announcements/${a.id}/read`); await load(); }, 'Marked as read.') }));
        if (a.urgent && !a.confirmedAt) actions.append(el('button', { class: 'btn small warn', type: 'button', text: 'Confirm', onclick: (e) => act(e.target, async () => { await ctx.api('POST', `/api/announcements/${a.id}/confirm`); await load(); }, 'Confirmed.') }));
        if (a.confirmedAt) actions.append(pill('confirmed', 'Done'));
        else if (a.readAt) actions.append(pill('read', 'Done'));
      }
      return [
        el('div', {}, el('div', { class: 'row' }, el('b', { text: a.title }), a.urgent ? pill('urgent') : null, isTeacher ? pill(a.status) : null),
          el('div', { text: a.body }), el('small', { text: a.publishAt ? `Publish ${fmtTime(a.publishAt)}${a.expiresAt ? ` · expires ${fmtTime(a.expiresAt)}` : ''}` : '' })),
        actions,
      ];
    });
    fill(list, table(['Announcement', 'Actions'], rows));
  }

  function scheduleForm(a) {
    const f = el('form', { class: 'form inline' },
      el('label', {}, 'Publish at', el('input', { type: 'datetime-local', name: 'publishAt', required: true })),
      el('label', {}, 'Expires at (optional)', el('input', { type: 'datetime-local', name: 'expiresAt' })),
      el('button', { class: 'btn', type: 'submit', text: 'Schedule' }));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = formValues(f);
      const body = { publishAt: toIso(v.publishAt) };
      if (v.expiresAt) body.expiresAt = toIso(v.expiresAt);
      act(f.querySelector('button'), async () => { await ctx.api('POST', `/api/announcements/${a.id}/schedule`, body); clear(detail); await load(); }, 'Scheduled. It will publish on time.');
    });
    fill(detail, el('h3', { text: `Schedule: ${a.title}` }), f);
  }

  async function receipts(a) {
    const r = await ctx.api('GET', `/api/announcements/${a.id}/receipts`);
    fill(detail, el('h3', { text: `Read receipts: ${a.title}` }),
      el('div', { class: 'stats' },
        el('div', { class: 'stat' }, el('b', { text: `${r.readRate}%` }), `read (${r.read}/${r.parents})`),
        r.urgent ? el('div', { class: 'stat' }, el('b', { text: `${r.confirmedRate}%` }), `confirmed (${r.confirmed}/${r.parents})`) : null),
      el('p', {}, el('b', { text: 'Not read yet: ' }), r.notRead.map((p) => p.name).join(', ') || 'nobody'),
      r.urgent ? el('p', {}, el('b', { text: 'Not confirmed yet: ' }), r.notConfirmed.map((p) => p.name).join(', ') || 'nobody') : null);
  }

  const parts = [el('div', { class: 'row' }, q, el('button', { class: 'btn ghost', type: 'button', text: 'Search', onclick: (e) => act(e.target, load) }))];
  if (isTeacher) {
    const f = el('form', { class: 'form' },
      el('label', {}, 'Title', el('input', { name: 'title', required: true, minlength: 3, maxlength: 120 })),
      el('label', {}, 'Message', el('textarea', { name: 'body', required: true, maxlength: 2000 })),
      el('label', { class: 'row' }, el('input', { type: 'checkbox', name: 'urgent', value: 'yes' }), 'Urgent (every parent must confirm)'),
      el('button', { class: 'btn', type: 'submit', text: 'Save as draft' }));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = formValues(f);
      act(f.querySelector('button'), async () => {
        await ctx.api('POST', '/api/announcements', { classId: ctx.me.classId, title: v.title, body: v.body, urgent: v.urgent === 'yes' });
        f.reset(); await load();
      }, 'Draft saved.');
    });
    parts.unshift(el('h3', { text: 'New announcement' }), f, el('h3', { text: 'Announcements' }));
  }
  root.append(card('Announcements', 's2', OWNER, ...parts, list, detail));
  await act(null, load);
}

// ---------------- calendar ----------------
async function calendar(root, ctx) {
  const isTeacher = ctx.me.role === 'teacher';
  const classes = isTeacher
    ? [{ value: ctx.me.classId, label: ctx.me.className || 'My class' }]
    : [...new Map(ctx.me.children.map((c) => [c.classId, { value: c.classId, label: `${c.className} (${c.name})` }])).values()];
  if (!classes.length) return;
  const classSel = select('classId', classes);
  const month = el('input', { type: 'month', value: thisMonth() });
  const grid = el('div');
  const eventsBox = el('div');

  async function load() {
    const data = await ctx.api('GET', `/api/classes/${classSel.value}/calendar?month=${month.value}`);
    const byDate = new Map();
    for (const ev of data.events) { if (!byDate.has(ev.date)) byDate.set(ev.date, []); byDate.get(ev.date).push(ev); }
    const hol = new Map(data.holidays.map((h) => [h.date, h.name]));
    const cal = el('div', { class: 'cal' }, ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => el('div', { class: 'head', text: d })));
    const firstDow = new Date(`${data.month}-01T00:00:00Z`).getUTCDay();
    for (let i = 0; i < firstDow; i += 1) cal.append(el('div'));
    for (const d of data.days) {
      const cell = el('div', { class: `day ${d.open ? '' : 'closed'}` }, el('div', { class: 'num', text: d.date.slice(8) }));
      if (hol.has(d.date)) cell.append(el('span', { class: 'ev hol', text: hol.get(d.date) }));
      for (const ev of byDate.get(d.date) || []) cell.append(el('span', { class: `ev ${ev.type}`, text: ev.title }));
      if (!d.open && !hol.has(d.date) && d.reason === 'weekly_day_off') cell.append(el('small', { text: 'day off' }));
      cal.append(cell);
    }
    fill(grid, cal, el('small', { class: 'muted', text: `Holidays source: ${data.holidaySource === 'nager' ? 'Nager.Date (just fetched)' : data.holidaySource === 'cache' ? 'saved copy from Nager.Date' : 'not available'}` }));
    if (isTeacher) {
      const own = data.events.filter((e) => e.classId === ctx.me.classId);
      fill(eventsBox, table(['Date', 'Event', ''], own.map((ev) => [ev.date, `${ev.title}${ev.type === 'closure' ? ' (closure)' : ''}`,
        el('button', { class: 'btn small bad', type: 'button', text: 'Delete', onclick: (e) => act(e.target, async () => { await ctx.api('DELETE', `/api/events/${ev.id}`); await load(); }, 'Event deleted.') })])));
    }
  }

  const parts = [el('div', { class: 'form inline' }, el('label', {}, 'Class', classSel), el('label', {}, 'Month', month),
    el('button', { class: 'btn ghost', type: 'button', text: 'Show', onclick: (e) => act(e.target, load) })), grid];
  if (isTeacher) {
    const f = el('form', { class: 'form inline' },
      el('label', {}, 'Title', el('input', { name: 'title', required: true, minlength: 3, maxlength: 80 })),
      el('label', {}, 'Date', el('input', { type: 'date', name: 'date', required: true, min: cairoToday() })),
      el('label', {}, 'Type', select('type', [{ value: 'event', label: 'Class event' }, { value: 'closure', label: 'Closure (nursery closed)' }])),
      el('label', {}, 'Description', el('input', { name: 'description', maxlength: 500 })),
      el('button', { class: 'btn', type: 'submit', text: 'Add' }));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = formValues(f);
      const body = { title: v.title, date: v.date, type: v.type };
      if (v.description) body.description = v.description;
      act(f.querySelector('button'), async () => { await ctx.api('POST', `/api/classes/${ctx.me.classId}/events`, body); f.reset(); await load(); }, 'Added to the calendar.');
    });
    parts.push(el('h3', { text: 'Add an event or closure' }), el('p', { class: 'muted', text: 'Events cannot be placed on public holidays or closed days.' }), f, el('h3', { text: 'My class events this month' }), eventsBox);
  }
  root.append(card('Nursery calendar', 's2', OWNER, ...parts));
  await act(null, load);
}

export async function renderCalendar(root, ctx) {
  await announcements(root, ctx);
  await calendar(root, ctx);
}
