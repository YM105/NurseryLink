// S3 Attendance and Absences pages (owner: Yahia Hesham).
import { el, clear, fill, card, table, pill, act, formValues, cairoToday, thisMonth, select, fmtTime } from './ui.js';

const OWNER = 'S3 · Attendance and Absences · Yahia Hesham';
const REASONS = ['sick', 'family', 'travel', 'other'].map((r) => ({ value: r, label: r }));
const statusCell = (a) => el('div', { class: 'row' }, pill(a.status), a.late ? pill('Late', 'late') : null,
  a.closedDaysSource === 'fallback' ? el('small', { class: 'muted', text: 'counted without the calendar' }) : null);

// ---------------- parent ----------------
async function parentView(root, ctx) {
  const kids = ctx.me.children;
  if (!kids.length) { root.append(card('Absences', 's3', OWNER, el('p', { class: 'empty', text: 'Link a child first (Daily updates page).' }))); return; }
  const list = el('div');
  const rate = el('div');

  async function loadList() {
    const data = await ctx.api('GET', '/api/absences');
    const today = cairoToday();
    fill(list, table(['Child', 'Dates', 'Reason', 'Nursery days', 'Status', ''], data.items.map((a) => [
      a.childName, `${a.startDate} to ${a.endDate}`, `${a.reason}${a.note ? `: ${a.note}` : ''}`, String(a.nurseryDays), statusCell(a),
      a.status === 'Reported' && a.startDate > today
        ? el('button', { class: 'btn small bad', type: 'button', text: 'Cancel', onclick: (e) => act(e.target, async () => { await ctx.api('PATCH', `/api/absences/${a.id}/status`, { status: 'Cancelled' }); await loadList(); }, 'Absence cancelled.') })
        : '',
    ])));
  }

  const f = el('form', { class: 'form' },
    el('label', {}, 'Child', select('childId', kids.map((k) => ({ value: k.id, label: k.name })))),
    el('div', { class: 'form inline' },
      el('label', {}, 'From', el('input', { type: 'date', name: 'startDate', required: true, min: cairoToday() })),
      el('label', {}, 'To', el('input', { type: 'date', name: 'endDate', required: true, min: cairoToday() })),
      el('label', {}, 'Reason', select('reason', REASONS))),
    el('label', {}, 'Note for the teacher (optional, encrypted)', el('textarea', { name: 'note', maxlength: 500 })),
    el('small', { class: 'muted', text: 'At most 10 nursery days. Fridays, Saturdays, public holidays and closures are not counted. A report for today after 08:00 is marked Late.' }),
    el('button', { class: 'btn', type: 'submit', text: 'Report absence' }));
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = formValues(f);
    const body = { childId: v.childId, startDate: v.startDate, endDate: v.endDate, reason: v.reason };
    if (v.note) body.note = v.note;
    act(f.querySelector('button'), async () => {
      const r = await ctx.api('POST', '/api/absences', body);
      f.reset();
      await loadList();
      return r;
    }, 'Absence reported. The teacher has been notified.');
  });

  const rateChild = select('childId', kids.map((k) => ({ value: k.id, label: k.name })));
  const rateMonth = el('input', { type: 'month', value: thisMonth() });
  async function loadRate() {
    const r = await ctx.api('GET', `/api/children/${rateChild.value}/attendance/monthly?month=${rateMonth.value}`);
    fill(rate, el('div', { class: 'stats' },
      el('div', { class: 'stat' }, el('b', { text: `${r.rate}%` }), 'attendance rate'),
      el('div', { class: 'stat' }, el('b', { text: `${r.attendedDays}/${r.openDays}` }), 'days attended / open')));
  }

  root.append(el('div', { class: 'grid2' },
    card('Report an absence', 's3', OWNER, f),
    card('Monthly attendance rate', 's3', 'Nursery days attended ÷ nursery days open',
      el('div', { class: 'form inline' }, el('label', {}, 'Child', rateChild), el('label', {}, 'Month', rateMonth),
        el('button', { class: 'btn ghost', type: 'button', text: 'Show', onclick: (e) => act(e.target, loadRate) })), rate)));
  root.append(card('My absence reports', 's3', 'You can cancel a report before it starts', list));
  await act(null, loadList);
  await act(null, loadRate);
}

// ---------------- teacher ----------------
async function teacherView(root, ctx) {
  const classId = ctx.me.classId;
  const date = el('input', { type: 'date', value: cairoToday() });
  const expected = el('div');
  const notes = el('div');
  const list = el('div');
  const follow = el('div');
  const monthly = el('div');
  const month = el('input', { type: 'month', value: thisMonth() });
  const reportMonth = el('input', { type: 'month' });

  async function loadExpected() {
    const r = await ctx.api('GET', `/api/classes/${classId}/attendance?date=${date.value}`);
    if (!r.open) { fill(expected, el('p', { class: 'notice', text: `The nursery is closed on this date (${r.reason}).` })); return; }
    fill(expected, el('div', { class: 'stats' },
      el('div', { class: 'stat' }, el('b', { text: String(r.expected.length) }), 'expected'),
      el('div', { class: 'stat' }, el('b', { text: String(r.absent.length) }), 'reported absent'),
      el('div', { class: 'stat' }, el('b', { text: String(r.enrolled) }), 'enrolled')),
    el('p', {}, el('b', { text: 'Expected: ' }), r.expected.map((c) => c.name).join(', ') || 'nobody'),
    el('p', {}, el('b', { text: 'Absent: ' }), r.absent.map((c) => `${c.name} (${c.status})`).join(', ') || 'nobody'),
    r.closedDaysSource === 'fallback' ? el('p', { class: 'notice', text: 'The calendar service did not answer; only Fridays and Saturdays are treated as closed.' }) : null);
  }
  async function loadNotes() {
    const r = await ctx.api('GET', `/api/classes/${classId}/notifications?unread=true`);
    fill(notes, r.items.length ? table(['When', 'Notification', ''], r.items.map((n) => [fmtTime(n.createdAt), n.message,
      el('button', { class: 'btn small ghost', type: 'button', text: 'Mark read', onclick: (e) => act(e.target, async () => { await ctx.api('PATCH', `/api/notifications/${n.id}/read`); await loadNotes(); }) })]))
      : el('p', { class: 'empty', text: 'No new notifications.' }));
  }
  async function loadList() {
    const data = await ctx.api('GET', '/api/absences');
    fill(list, table(['Child', 'Dates', 'Reason', 'Days', 'Status', ''], data.items.map((a) => [
      a.childName, `${a.startDate} to ${a.endDate}`, `${a.reason}${a.note ? `: ${a.note}` : ''}`, String(a.nurseryDays), statusCell(a),
      a.status === 'Reported'
        ? el('button', { class: 'btn small ok', type: 'button', text: 'Acknowledge', onclick: (e) => act(e.target, async () => { await ctx.api('PATCH', `/api/absences/${a.id}/status`, { status: 'Acknowledged' }); await loadList(); }, 'Acknowledged.') })
        : '',
    ])));
  }
  async function loadFollow() {
    const r = await ctx.api('GET', `/api/classes/${classId}/followups?status=open`);
    fill(follow, table(['Child', 'Sick since', 'Nursery days in a row', ''], r.items.map((x) => [x.name, x.fromDate, String(x.sickDays),
      el('button', { class: 'btn small ok', type: 'button', text: 'Followed up', onclick: (e) => act(e.target, async () => { await ctx.api('POST', `/api/followups/${x.id}/done`); await loadFollow(); }, 'Marked as followed up.') })])));
  }
  async function loadMonthly() {
    const r = await ctx.api('GET', `/api/classes/${classId}/attendance/monthly?month=${month.value}`);
    fill(monthly, table(['Child', 'Open days', 'Attended', 'Rate'], r.items.map((i) => [i.name, String(i.openDays), String(i.attendedDays), `${i.rate}%`])));
  }
  async function downloadReport() {
    const q = reportMonth.value ? `?month=${reportMonth.value}` : '';
    const r = await ctx.api('GET', `/api/classes/${classId}/reports/monthly${q}`);
    window.open(r.url, '_blank', 'noopener,noreferrer');
  }

  root.append(el('div', { class: 'grid2' },
    card('Expected attendance', 's3', OWNER, el('div', { class: 'row' }, el('label', {}, 'Date', date),
      el('button', { class: 'btn ghost', type: 'button', text: 'Show', onclick: (e) => act(e.target, loadExpected) })), expected),
    card('New absence notifications', 's3', 'Created for each new absence (SNS topic → Notify Lambda)', notes)));
  root.append(card('Absence reports for my class', 's3', 'Reported → Acknowledged', list));
  root.append(el('div', { class: 'grid2' },
    card('Sick follow up', 's3', '3 or more nursery days in a row with reason Sick (checked every night)', follow),
    card('Monthly attendance', 's3', 'Rates per child, and the saved monthly report',
      el('div', { class: 'row' }, el('label', {}, 'Month', month), el('button', { class: 'btn ghost', type: 'button', text: 'Show', onclick: (e) => act(e.target, loadMonthly) })), monthly,
      el('h3', { text: 'Monthly report (CSV)' }),
      el('div', { class: 'row' }, el('label', {}, 'Month (default: last month)', reportMonth),
        el('button', { class: 'btn', type: 'button', text: 'Download', onclick: (e) => act(e.target, downloadReport) })),
      el('small', { class: 'muted', text: 'The download link expires after 5 minutes.' }))));
  await act(null, loadExpected);
  await act(null, loadNotes);
  await act(null, loadList);
  await act(null, loadFollow);
  await act(null, loadMonthly);
}

export async function renderAbsences(root, ctx) {
  return ctx.me.role === 'teacher' ? teacherView(root, ctx) : parentView(root, ctx);
}
