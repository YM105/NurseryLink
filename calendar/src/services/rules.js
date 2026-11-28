'use strict';
// S2 Announcements and Calendar: business rules as pure functions (unit tested).
const dates = require('../lib/dates');

// ---- announcement workflow: Draft -> Scheduled -> Published -> Expired ----
const EDITABLE = ['Draft', 'Scheduled'];
const canEdit = (status) => EDITABLE.includes(status);
const canSchedule = (status) => status === 'Draft';
const canPublishNow = (status) => status === 'Draft' || status === 'Scheduled';
const canDelete = (status) => EDITABLE.includes(status);
const canExpire = (status) => status === 'Published';

// Times for scheduling: publishAt must be in the future, expiresAt after publishAt.
function checkScheduleTimes(publishAt, expiresAt, now = new Date()) {
  const p = Date.parse(publishAt);
  if (!(p > now.getTime())) return 'publishAt must be in the future';
  if (expiresAt !== undefined && expiresAt !== null) {
    const e = Date.parse(expiresAt);
    if (!(e > p)) return 'expiresAt must be after publishAt';
  }
  return null;
}

// EventBridge Scheduler one time expression, in UTC: at(yyyy-mm-ddThh:mm:ss)
function atExpression(iso) { return `at(${new Date(iso).toISOString().slice(0, 19)})`; }

// Read receipts summary for the teacher.
function receiptSummary(parents, reads) {
  const byParent = new Map(reads.map((r) => [r.parent_id, r]));
  const read = parents.filter((p) => byParent.has(p.id));
  const confirmed = parents.filter((p) => byParent.get(p.id) && byParent.get(p.id).confirmed_at);
  const pct = (n) => (parents.length ? Math.round((n / parents.length) * 100) : 0);
  return {
    parents: parents.length,
    read: read.length,
    readRate: pct(read.length),
    confirmed: confirmed.length,
    confirmedRate: pct(confirmed.length),
    notRead: parents.filter((p) => !byParent.has(p.id)).map((p) => ({ parentId: p.id, name: p.name })),
    notConfirmed: parents.filter((p) => !(byParent.get(p.id) && byParent.get(p.id).confirmed_at)).map((p) => ({ parentId: p.id, name: p.name })),
  };
}

// ---- closed days rule for the whole system ----
// holidays: [{date, name}], closures: [{date, title}]
function closedDays(from, to, holidays, closures) {
  const hol = new Map(holidays.map((h) => [h.date, h.name]));
  const clo = new Map(closures.map((c) => [c.date, c.title]));
  const out = [];
  for (const d of dates.eachDate(from, to)) {
    if (hol.has(d)) out.push({ date: d, reason: 'public_holiday', name: hol.get(d) });
    else if (clo.has(d)) out.push({ date: d, reason: 'closure', name: clo.get(d) });
    else if (dates.isWeeklyOff(d)) out.push({ date: d, reason: 'weekly_day_off', name: dates.weekday(d) === 5 ? 'Friday' : 'Saturday' });
  }
  return out;
}

// Can a class event or closure be placed on this date?
function eventPlacementError(date, holidays, closed) {
  if (holidays.some((h) => h.date === date)) return { code: 'DATE_IS_HOLIDAY', message: 'This date is a public holiday.' };
  if (closed.some((c) => c.date === date)) return { code: 'DATE_CLOSED', message: 'The nursery is already closed on this date.' };
  return null;
}

// Keep only well formed holiday items from Nager.Date.
function cleanHolidays(items, year) {
  if (!Array.isArray(items)) return [];
  return items
    .filter((h) => h && dates.isValidDate(h.date) && h.date.startsWith(String(year)) && typeof h.name === 'string' && h.name.length > 0 && h.name.length <= 120)
    .map((h) => ({ date: h.date, name: h.name }));
}

// Escape % and _ so a keyword search cannot turn into a wildcard pattern.
function likePattern(q) { return `%${String(q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`; }

module.exports = {
  canEdit, canSchedule, canPublishNow, canDelete, canExpire, checkScheduleTimes, atExpression,
  receiptSummary, closedDays, eventPlacementError, cleanHolidays, likePattern,
};
