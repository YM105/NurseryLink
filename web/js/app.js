// NurseryLink frontend: one web app shared by the three services.
// Shared login (S1), role based navigation, and the three service pages.
import { api, publicApi, session, refresh, siteKey } from './api.js';
import { el, clear, toast, showError, formValues } from './ui.js';
import { renderUpdates } from './updates.js';
import { renderCalendar } from './calendar.js';
import { renderAbsences } from './absences.js';

const $ = (id) => document.getElementById(id);
const ctx = { me: null, api, reloadMe };
const widgets = {};
const tokens = {};

// ---------- Cloudflare Turnstile (bot check on login and register) ----------
function renderTurnstile(containerId) {
  const draw = () => {
    if (!window.turnstile) { setTimeout(draw, 200); return; }
    if (widgets[containerId] !== undefined) { window.turnstile.reset(widgets[containerId]); tokens[containerId] = null; return; }
    widgets[containerId] = window.turnstile.render(`#${containerId}`, {
      sitekey: siteKey(),
      callback: (t) => { tokens[containerId] = t; },
      'expired-callback': () => { tokens[containerId] = null; },
    });
  };
  draw();
}
function needToken(containerId) {
  const t = tokens[containerId];
  if (!t) { toast('Please complete the bot check first.', 'error'); return null; }
  return t;
}

// ---------- auth views ----------
function showAuth() {
  $('appView').hidden = true; $('tabs').hidden = true; $('who').hidden = true; $('authView').hidden = false;
  renderTurnstile('loginTurnstile');
  renderTurnstile('registerTurnstile');
}

document.querySelectorAll('[data-auth]').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('[data-auth]').forEach((x) => x.classList.toggle('active', x === b));
  $('loginForm').hidden = b.dataset.auth !== 'login';
  $('registerForm').hidden = b.dataset.auth !== 'register';
}));

$('loginForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const turnstileToken = needToken('loginTurnstile');
  if (!turnstileToken) return;
  const v = formValues(ev.target);
  const btn = ev.target.querySelector('button');
  btn.disabled = true;
  try {
    const out = await publicApi('POST', '/api/auth/login', { email: v.email, password: v.password, turnstileToken });
    session.set(out);
    ev.target.reset();
    await reloadMe();
  } catch (e) { showError(e); } finally { btn.disabled = false; renderTurnstile('loginTurnstile'); }
});

$('registerForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const turnstileToken = needToken('registerTurnstile');
  if (!turnstileToken) return;
  const v = formValues(ev.target);
  const btn = ev.target.querySelector('button');
  btn.disabled = true;
  try {
    // Send only the fields the API accepts (the Turnstile widget also adds a hidden
    // cf-turnstile-response input to the form, which the backend rightly rejects).
    await publicApi('POST', '/api/auth/register', {
      name: v.name, email: v.email, phone: v.phone, password: v.password, childCode: v.childCode, turnstileToken,
    });
    ev.target.reset();
    toast('Account created. You can log in now.', 'ok');
    document.querySelector('[data-auth="login"]').click();
  } catch (e) { showError(e); } finally { btn.disabled = false; renderTurnstile('registerTurnstile'); }
});

$('logoutBtn').addEventListener('click', async () => {
  try { await api('POST', '/api/auth/logout'); } catch (_) { /* already logged out */ }
  session.clear();
  ctx.me = null;
  showAuth();
});

// ---------- app shell ----------
const PAGES = {
  parent: [['updates', 'Daily updates', renderUpdates], ['calendar', 'Announcements and calendar', renderCalendar], ['absences', 'Absences', renderAbsences]],
  teacher: [['updates', 'Daily updates', renderUpdates], ['calendar', 'Announcements and calendar', renderCalendar], ['absences', 'Attendance', renderAbsences]],
};
let current = 'updates';

function showPage(key) {
  current = key;
  const pages = PAGES[ctx.me.role];
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.page === key));
  const root = clear($('appView'));
  const page = pages.find((p) => p[0] === key) || pages[0];
  page[2](root, ctx).catch(showError);
}

async function reloadMe() {
  ctx.me = await api('GET', '/api/auth/me');
  $('authView').hidden = true;
  $('appView').hidden = false;
  $('who').hidden = false;
  $('whoName').textContent = ctx.me.name;
  $('whoRole').textContent = ctx.me.role === 'teacher' ? `teacher · ${ctx.me.className || ''}` : 'parent';
  const tabs = clear($('tabs'));
  tabs.hidden = false;
  for (const [key, label] of PAGES[ctx.me.role]) {
    tabs.append(el('button', { type: 'button', dataset: { page: key }, text: label, onclick: () => showPage(key) }));
  }
  showPage(current);
}

(async function start() {
  if (session.hasRefresh() && (await refresh())) {
    try { await reloadMe(); return; } catch (_) { session.clear(); }
  }
  showAuth();
}());
