// S1 Daily Updates pages (owner: Martin Matta).
import { el, clear, fill, card, table, pill, act, formValues, cairoToday, select, fmtTime, toast } from './ui.js';

const MEALS = [{ value: 'all', label: 'All' }, { value: 'some', label: 'Some' }, { value: 'none', label: 'None' }];
const MOODS = ['happy', 'calm', 'tired', 'upset'].map((m) => ({ value: m, label: m }));
const OWNER = 'S1 · Daily Updates · Martin Matta';

function describe(u) {
  const meals = u.meals ? `Breakfast ${u.meals.breakfast}, lunch ${u.meals.lunch}, snack ${u.meals.snack}` : '';
  const nap = u.napStart ? `Nap ${u.napStart} to ${u.napEnd}` : 'No nap';
  return el('div', {},
    el('div', { class: 'row' }, el('b', { text: u.date }), pill(u.status), u.absenceFlag ? pill('reported absent', 'flag') : null,
      u.absenceCheck === 'unverified' ? pill('absence not checked yet', 'flag') : null),
    el('div', { text: `${meals}. ${nap}. Mood: ${u.mood}.` }),
    u.activities && u.activities.length ? el('div', { class: 'muted', text: `Activities: ${u.activities.join(', ')}` }) : null,
    u.notes ? el('div', { text: `Notes: ${u.notes}` }) : null);
}

// ---------------- parent ----------------
async function parentView(root, ctx) {
  const kids = ctx.me.children;
  const linkForm = el('form', { class: 'form inline' },
    el('label', {}, 'Child code', el('input', { name: 'childCode', required: true, pattern: '[A-Za-z0-9]{6}', maxlength: 6 })),
    el('button', { class: 'btn', type: 'submit', text: 'Link another child' }));
  linkForm.addEventListener('submit', (e) => {
    e.preventDefault();
    act(linkForm.querySelector('button'), async () => { await ctx.api('POST', '/api/children/link', formValues(linkForm)); await ctx.reloadMe(); }, 'Child linked.');
  });
  root.append(card('My children', 's1', OWNER, kids.length ? el('p', { text: kids.map((k) => `${k.name} (${k.className})`).join(' · ') }) : el('p', { class: 'empty', text: 'No child linked yet.' }), linkForm));
  if (!kids.length) return;

  const childSel = select('childId', kids.map((k) => ({ value: k.id, label: k.name })));
  const to = el('input', { type: 'date', name: 'to', value: cairoToday() });
  const from = el('input', { type: 'date', name: 'from' });
  const week = el('input', { type: 'week', name: 'week' });
  const out = el('div');
  const summary = el('div');
  async function load() {
    const q = new URLSearchParams();
    if (from.value) q.set('from', from.value);
    if (to.value) q.set('to', to.value);
    const data = await ctx.api('GET', `/api/children/${childSel.value}/updates?${q}`);
    fill(out, data.items.length ? el('div', { class: 'form' }, data.items.map((u) => el('div', { class: 'card' }, describe(u))))
      : el('p', { class: 'empty', text: 'No published updates in this period.' }));
    const s = await ctx.api('GET', `/api/children/${childSel.value}/updates/summary${week.value ? `?week=${week.value}` : ''}`);
    fill(summary, el('div', { class: 'stats' },
      el('div', { class: 'stat' }, el('b', { text: `${s.mealsFinishedPercent}%` }), 'meals finished'),
      el('div', { class: 'stat' }, el('b', { text: `${s.averageNapMinutes} min` }), 'average nap'),
      el('div', { class: 'stat' }, el('b', { text: String(s.days) }), 'days recorded')),
    el('p', { class: 'muted', text: `Mood trend ${s.from} to ${s.to}: ${s.moodTrend.map((m) => `${m.date.slice(5)} ${m.mood}`).join(', ') || 'none'}` }));
  }
  const btn = el('button', { class: 'btn', type: 'button', text: 'Show', onclick: (e) => act(e.target, load) });
  root.append(card('Timeline and weekly summary', 's1', OWNER,
    el('div', { class: 'form inline' }, el('label', {}, 'Child', childSel), el('label', {}, 'From', from), el('label', {}, 'To', to), el('label', {}, 'Week', week), btn),
    el('h3', { text: 'Weekly summary' }), summary, el('h3', { text: 'Published updates' }), out));
  await act(null, load);
}

// ---------------- teacher ----------------
function updateForm(ctx, kids, existing, onDone) {
  const f = el('form', { class: 'form' },
    existing ? null : el('label', {}, 'Child', select('childId', kids.map((k) => ({ value: k.id, label: k.name })))),
    el('fieldset', {}, el('legend', { text: 'Meals' }),
      el('label', {}, 'Breakfast', select('breakfast', MEALS, existing && existing.meals.breakfast)),
      el('label', {}, 'Lunch', select('lunch', MEALS, existing && existing.meals.lunch)),
      el('label', {}, 'Snack', select('snack', MEALS, existing && existing.meals.snack))),
    el('div', { class: 'form inline' },
      el('label', {}, 'Nap start', el('input', { type: 'time', name: 'napStart', value: existing ? existing.napStart || '' : '' })),
      el('label', {}, 'Nap end', el('input', { type: 'time', name: 'napEnd', value: existing ? existing.napEnd || '' : '' })),
      el('label', {}, 'Mood', select('mood', MOODS, existing && existing.mood))),
    el('label', {}, 'Activities (comma separated)', el('input', { name: 'activities', maxlength: 400, value: existing ? existing.activities.join(', ') : '' })),
    el('label', {}, 'Notes (encrypted)', el('textarea', { name: 'notes', maxlength: 500, text: existing ? existing.notes || '' : '' })),
    el('button', { class: 'btn', type: 'submit', text: existing ? (existing.status === 'Published' ? 'Save correction' : 'Save draft') : 'Save as draft' }));
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = formValues(f);
    const body = {
      meals: { breakfast: v.breakfast, lunch: v.lunch, snack: v.snack },
      mood: v.mood,
      activities: v.activities ? v.activities.split(',').map((s) => s.trim()).filter(Boolean) : [],
    };
    if (v.napStart) body.napStart = v.napStart;
    if (v.napEnd) body.napEnd = v.napEnd;
    if (v.notes) body.notes = v.notes;
    act(f.querySelector('button'), async () => {
      const r = existing ? await ctx.api('PUT', `/api/updates/${existing.id}`, body) : await ctx.api('POST', '/api/updates', { childId: v.childId, ...body });
      if (r && r.warning) toast(r.warning);
      onDone();
    }, existing ? 'Saved.' : 'Draft saved.');
  });
  return f;
}

async function teacherView(root, ctx) {
  const classId = ctx.me.classId;
  const kids = ctx.me.children;
  const date = el('input', { type: 'date', value: cairoToday() });
  const checklist = el('div');
  const records = el('div');
  const editor = el('div');

  async function loadChecklist() {
    const c = await ctx.api('GET', `/api/classes/${classId}/updates/missing?date=${date.value}`);
    if (c.open === false) { fill(checklist, el('p', { class: 'notice', text: `The nursery is closed on this date (${c.reason}).` })); return; }
    fill(checklist, 
      el('div', { class: 'stats' },
        el('div', { class: 'stat' }, el('b', { text: `${c.completion}%` }), 'completion'),
        el('div', { class: 'stat' }, el('b', { text: `${c.recorded}/${c.expected}` }), 'recorded / expected'),
        el('div', { class: 'stat' }, el('b', { text: String(c.drafts) }), 'drafts')),
      c.absenceSource === 'fallback' ? el('p', { class: 'notice', text: 'The attendance service did not answer, so every enrolled child is shown as expected.' }) : null,
      el('p', {}, el('b', { text: 'Still missing: ' }), c.missing.map((m) => m.name).join(', ') || 'nobody'),
      el('p', {}, el('b', { text: 'Reported absent: ' }), c.absent.map((m) => m.name).join(', ') || 'nobody'));
  }

  async function loadRecords() {
    const rows = [];
    for (const k of kids) {
      const data = await ctx.api('GET', `/api/children/${k.id}/updates?from=${date.value}&to=${date.value}`);
      for (const u of data.items) {
        const actions = el('div', { class: 'row' });
        if (u.status === 'Draft') {
          actions.append(el('button', { class: 'btn small ok', type: 'button', text: 'Publish', onclick: (e) => act(e.target, async () => { await ctx.api('POST', `/api/updates/${u.id}/publish`); await refreshAll(); }, 'Published.') }));
          actions.append(el('button', { class: 'btn small bad', type: 'button', text: 'Delete', onclick: (e) => act(e.target, async () => { await ctx.api('DELETE', `/api/updates/${u.id}`); await refreshAll(); }, 'Draft deleted.') }));
        }
        actions.append(el('button', { class: 'btn small ghost', type: 'button', text: u.status === 'Published' ? 'Correct' : 'Edit',
          onclick: () => { fill(editor, el('h3', { text: `${u.status === 'Published' ? 'Correct' : 'Edit'} ${k.name}` }), updateForm(ctx, kids, u, refreshAll)); } }));
        if (u.status === 'Published') {
          actions.append(el('button', { class: 'btn small ghost', type: 'button', text: 'History', onclick: (e) => act(e.target, async () => {
            const h = await ctx.api('GET', `/api/updates/${u.id}/edits`);
            fill(editor, el('h3', { text: `Edit history: ${k.name}` }), table(['When', 'Who', 'What changed'],
              h.items.map((x) => [fmtTime(x.editedAt), x.editedBy, x.changes.map((c) => c.field).join(', ')])));
          }) }));
        }
        rows.push([k.name, describe(u), actions]);
      }
    }
    fill(records, table(['Child', 'Update', 'Actions'], rows));
  }

  async function refreshAll() { clear(editor); await loadChecklist(); await loadRecords(); }
  const publishAll = el('button', { class: 'btn ok', type: 'button', text: 'Publish all ready drafts',
    onclick: (e) => act(e.target, async () => { const r = await ctx.api('POST', `/api/classes/${classId}/updates/publish`, { date: date.value }); toast(`Published ${r.published}, skipped ${r.skipped}.`, 'ok'); await refreshAll(); }) });

  root.append(card(`Today's checklist · ${ctx.me.className || ''}`, 's1', OWNER,
    el('div', { class: 'row' }, el('label', {}, 'Date', date), el('button', { class: 'btn ghost', type: 'button', text: 'Refresh', onclick: (e) => act(e.target, refreshAll) }), publishAll),
    checklist));
  root.append(el('div', { class: 'grid2' },
    card('Record a child\'s day', 's1', 'Only for today, only for your class, never for a child reported absent', updateForm(ctx, kids, null, refreshAll)),
    card('Records for this date', 's1', 'Drafts can be edited or deleted; published updates can be corrected on the same day', records, editor)));
  await act(null, refreshAll);
}

export async function renderUpdates(root, ctx) {
  return ctx.me.role === 'teacher' ? teacherView(root, ctx) : parentView(root, ctx);
}
