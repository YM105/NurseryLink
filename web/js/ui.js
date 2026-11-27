// Small DOM helpers. All text is inserted with textContent, never as HTML, so a
// script hidden in a note or an announcement can never run (safe rendering).

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export const clear = (node) => { while (node.firstChild) node.removeChild(node.firstChild); return node; };
// Replaces a node's content, skipping empty (null/false) children.
export const fill = (node, ...kids) => { clear(node).append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false)); return node; };

let toastTimer;
export function toast(message, kind = '') {
  const t = document.getElementById('toast');
  t.textContent = message;
  t.className = `toast ${kind}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4500);
}

// Shows an API error in a friendly way (with the request id for support).
export function showError(e) {
  const details = e.details && e.details.length ? ` (${e.details.map((d) => `${d.field}: ${d.issue}`).join('; ')})` : '';
  toast(`${e.message}${details}${e.requestId ? ` [${e.requestId.slice(0, 8)}]` : ''}`, 'error');
}

// Runs an async action from a button, disabling it meanwhile and showing errors.
export async function act(button, fn, okMessage) {
  if (button) button.disabled = true;
  try {
    const r = await fn();
    if (okMessage) toast(okMessage, 'ok');
    return r;
  } catch (e) { showError(e); return undefined; } finally { if (button) button.disabled = false; }
}

export function formValues(form) {
  const out = {};
  for (const [k, v] of new FormData(form).entries()) out[k] = typeof v === 'string' ? v.trim() : v;
  return out;
}

export function cairoToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
export const thisMonth = () => cairoToday().slice(0, 7);
export const pill = (text, cls = text) => el('span', { class: `pill ${cls}`, text });
export const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString() : '');

export function table(headers, rows) {
  if (!rows.length) return el('p', { class: 'empty', text: 'Nothing to show yet.' });
  return el('table', {}, el('thead', {}, el('tr', {}, headers.map((h) => el('th', { text: h })))),
    el('tbody', {}, rows.map((r) => el('tr', {}, r.map((c) => el('td', {}, c))))));
}

export function card(title, cls, owner, ...children) {
  return el('div', { class: `card ${cls || ''}` }, el('h2', { text: title }), owner ? el('div', { class: 'owner', text: owner }) : null, ...children);
}

export function select(name, options, value) {
  return el('select', { name }, options.map((o) => el('option', { value: o.value, selected: o.value === value ? true : undefined, text: o.label })));
}
