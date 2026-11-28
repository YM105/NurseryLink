'use strict';
// S2 function 3 and the closed days rule:
//  F3 Nursery calendar: class events merged with Egyptian public holidays from
//     Nager.Date (cached per year). An event cannot be placed on a public holiday
//     or closed day (409). A "Closure" event closes the nursery for that date.
//  Closed days endpoint: S1 and S3 ask S2 whether a date is a nursery day.
const express = require('express');
const db = require('../lib/db');
const logger = require('../lib/logger');
const v = require('../lib/validate');
const dates = require('../lib/dates');
const { wrap } = require('../lib/web');
const { requireAuth, requireAuthOrInternal, requireRole, assertClassAccess } = require('../lib/auth');
const { badRequest, conflict, notFound, forbidden } = require('../lib/errors');
const rules = require('../services/rules');
const holidays = require('../services/holidays');
const closedDays = require('../services/closedDays');

const router = express.Router();
const classParam = v.params({ classId: { type: 'uuid', required: true } });

router.get('/api/classes/:classId/calendar', requireAuth(), classParam, v.query({ month: { type: 'month' } }), wrap(async (req, res) => {
  const { classId } = req.params;
  await assertClassAccess(req, classId);
  const month = req.query.month || dates.cairoToday().slice(0, 7);
  const { from, to } = dates.monthRange(month);
  const hol = await holidays.between(from, to, req);
  const closed = await closedDays.forMonth(classId, month, req);
  const closedMap = new Map(closed.map((c) => [c.date, c]));
  const events = await db.many(
    `SELECT id, event_date AS date, title, description, type, class_id AS "classId" FROM calendar_events
      WHERE event_date BETWEEN $1 AND $2 AND (class_id = $3 OR type = 'closure') ORDER BY event_date`, [from, to, classId],
  );
  res.json({
    month,
    days: dates.eachDate(from, to).map((d) => (closedMap.has(d)
      ? { date: d, open: false, reason: closedMap.get(d).reason, name: closedMap.get(d).name }
      : { date: d, open: true })),
    events,
    holidays: hol.items,
    holidaySource: hol.source,
  });
}));

router.post('/api/classes/:classId/events', requireAuth(), requireRole('teacher'), classParam, v.body({
  title: { type: 'string', required: true, min: 3, max: 80 },
  date: { type: 'date', required: true },
  type: { type: 'enum', values: ['event', 'closure'], required: true },
  description: { type: 'string', max: 500 },
}), wrap(async (req, res) => {
  const { classId } = req.params;
  await assertClassAccess(req, classId, { teacherOnly: true });
  const { date } = req.body;
  if (date < dates.cairoToday()) throw badRequest('VALIDATION_FAILED', 'The date must be today or later.', [{ field: 'date', issue: 'must be today or later' }]);
  const hol = await holidays.between(date, date, req);
  const closed = await closedDays.between(classId, date, date, req);
  const problem = rules.eventPlacementError(date, hol.items, closed);
  if (problem) throw conflict(problem.code, problem.message);
  const ev = await db.one(
    `INSERT INTO calendar_events (class_id, title, description, event_date, type, created_by) VALUES ($1,$2,$3,$4,$5,$6)
     RETURNING id, event_date AS date, title, description, type, class_id AS "classId"`,
    [classId, req.body.title.trim(), req.body.description || null, date, req.body.type, req.user.id],
  );
  if (ev.type === 'closure') await closedDays.invalidateMonth(date.slice(0, 7));
  await logger.audit(ev.type === 'closure' ? 'CLOSURE_ADDED' : 'EVENT_ADDED', req, { eventId: ev.id, date });
  res.status(201).json({ event: ev });
}));

router.delete('/api/events/:eventId', requireAuth(), requireRole('teacher'), v.params({ eventId: { type: 'uuid', required: true } }), wrap(async (req, res) => {
  const ev = await db.one('SELECT id, class_id, type, event_date FROM calendar_events WHERE id = $1', [req.params.eventId]);
  if (!ev) throw notFound('Event not found.');
  if (ev.class_id !== req.user.classId) {
    await logger.security('AUTHZ_DENIED', req, { reason: 'event of another class', eventId: ev.id });
    throw forbidden('NOT_YOUR_CLASS', 'This event belongs to another class.');
  }
  await db.query('DELETE FROM calendar_events WHERE id = $1', [ev.id]);
  if (ev.type === 'closure') await closedDays.invalidateMonth(ev.event_date.slice(0, 7));
  await logger.audit('EVENT_DELETED', req, { eventId: ev.id });
  res.status(204).end();
}));

// Closed days rule for the whole system (used by S1 and S3 through S2's load balancer).
router.get('/api/classes/:classId/calendar/closed', requireAuthOrInternal(), classParam, v.query({
  from: { type: 'date', required: true }, to: { type: 'date', required: true },
}), wrap(async (req, res) => {
  const { classId } = req.params;
  const { from, to } = req.query;
  if (from > to) throw badRequest('VALIDATION_FAILED', 'from must be on or before to.', [{ field: 'from', issue: 'must be on or before to' }]);
  if (dates.diffDays(from, to) > 62) throw badRequest('RANGE_TOO_LONG', 'The range can be at most 62 days.');
  if (!req.internal) await assertClassAccess(req, classId);
  else if (!(await db.one('SELECT 1 FROM classes WHERE id = $1', [classId]))) throw notFound('Class not found.');
  res.json({ from, to, closed: await closedDays.between(classId, from, to, req) });
}));

module.exports = router;
