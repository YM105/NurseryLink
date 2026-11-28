'use strict';
// Egyptian public holidays from the external Nager.Date API (S2 only).
//   GET https://date.nager.at/api/v3/PublicHolidays/{year}/EG  (free, no key)
// Saved per year in public_holidays (Neon) and in ElastiCache. If Nager.Date fails,
// the saved copy is used and NAGER_FAILED is logged (CloudWatch alarm).
const db = require('../lib/db');
const cache = require('../lib/cache');
const logger = require('../lib/logger');
const rules = require('./rules');

async function fetchFromNager(year) {
  const res = await fetch(`https://date.nager.at/api/v3/PublicHolidays/${year}/EG`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Nager.Date returned ${res.status}`);
  return rules.cleanHolidays(await res.json(), year);
}

async function saveYear(year, items) {
  await db.tx(async (t) => {
    for (const h of items) {
      await t.query(
        `INSERT INTO public_holidays (holiday_date, name, year) VALUES ($1,$2,$3)
         ON CONFLICT (holiday_date) DO UPDATE SET name = EXCLUDED.name, fetched_at = now()`, [h.date, h.name, year],
      );
    }
  });
}

// Refreshes one year from Nager.Date (used by the yearly schedule and on a cache miss).
async function refreshYear(year, req) {
  try {
    const items = await fetchFromNager(year);
    if (items.length) await saveYear(year, items);
    await cache.del(`holidays:${year}`);
    logger.info('HOLIDAYS_REFRESHED', { year, count: items.length });
    return { items, source: 'nager' };
  } catch (e) {
    logger.warn('NAGER_FAILED', { year, reason: e.message });
    await logger.security('DEPENDENCY_FAILED', req, { target: 'Nager.Date', reason: e.message, fallback: 'saved copy' });
    return null;
  }
}

// Holidays for a year: cache, then Neon, then Nager.Date.
async function forYear(year, req) {
  const cached = await cache.get(`holidays:${year}`);
  if (cached) return { items: cached, source: 'cache' };
  let items = (await db.many('SELECT holiday_date AS date, name FROM public_holidays WHERE year = $1 ORDER BY holiday_date', [year]));
  let source = 'cache';
  if (!items.length) {
    const fresh = await refreshYear(year, req);
    if (fresh) { items = fresh.items; source = 'nager'; } else source = 'none';
  }
  if (items.length) await cache.set(`holidays:${year}`, items, 86400);
  return { items, source };
}

// Holidays between two dates (may span two years).
async function between(from, to, req) {
  const years = [...new Set([Number(from.slice(0, 4)), Number(to.slice(0, 4))])];
  const parts = await Promise.all(years.map((y) => forYear(y, req)));
  const items = parts.flatMap((p) => p.items).filter((h) => h.date >= from && h.date <= to);
  const source = parts.some((p) => p.source === 'nager') ? 'nager' : parts.every((p) => p.source === 'none') ? 'none' : 'cache';
  return { items, source };
}

module.exports = { forYear, between, refreshYear };
