'use strict';
// The closed days rule for the whole system: weekly days off (Friday, Saturday),
// Egyptian public holidays and Closure events. Cached per class and month in
// ElastiCache; cleared when a closure is added or removed.
const db = require('../lib/db');
const cache = require('../lib/cache');
const dates = require('../lib/dates');
const holidays = require('./holidays');
const rules = require('./rules');

async function closuresBetween(from, to) {
  return db.many(
    "SELECT event_date AS date, title FROM calendar_events WHERE type = 'closure' AND event_date BETWEEN $1 AND $2 ORDER BY event_date",
    [from, to],
  );
}

async function forMonth(classId, ym, req) {
  return cache.remember(`closed:${classId}:${ym}`, 3600, async () => {
    const { from, to } = dates.monthRange(ym);
    const hol = await holidays.between(from, to, req);
    const closures = await closuresBetween(from, to);
    return rules.closedDays(from, to, hol.items, closures);
  });
}

// Closed days between two dates (each month comes from the cache when possible).
async function between(classId, from, to, req) {
  const months = new Set();
  for (const d of dates.eachDate(from, to)) months.add(d.slice(0, 7));
  const all = [];
  for (const ym of months) all.push(...(await forMonth(classId, ym, req)));
  return all.filter((c) => c.date >= from && c.date <= to);
}

async function invalidateMonth(ym) {
  const classes = await db.many('SELECT id FROM classes');
  await cache.del(...classes.map((c) => `closed:${c.id}:${ym}`));
}

module.exports = { between, forMonth, invalidateMonth, closuresBetween };
