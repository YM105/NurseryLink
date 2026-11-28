'use strict';
// Jobs started by Amazon EventBridge Scheduler (no user, no HTTP):
//  * announcement-status: one schedule per announcement publishes or expires it on time
//  * refresh-holidays: yearly refresh of Egyptian public holidays from Nager.Date
const db = require('./lib/db');
const cache = require('./lib/cache');
const logger = require('./lib/logger');
const dates = require('./lib/dates');
const holidays = require('./services/holidays');

async function run(event) {
  logger.info('JOB_STARTED', { job: event.job });
  if (event.job === 'announcement-status') {
    const { announcementId, action } = event;
    let row;
    if (action === 'publish') {
      row = await db.one("UPDATE announcements SET status='Published', updated_at=now() WHERE id=$1 AND status='Scheduled' RETURNING id, class_id", [announcementId]);
    } else if (action === 'expire') {
      row = await db.one("UPDATE announcements SET status='Expired', updated_at=now() WHERE id=$1 AND status='Published' RETURNING id, class_id", [announcementId]);
    }
    if (row) await cache.del(`announcements:${row.class_id}:published`);
    await logger.audit(action === 'publish' ? 'ANNOUNCEMENT_PUBLISHED_ON_TIME' : 'ANNOUNCEMENT_EXPIRED', null, { announcementId, changed: Boolean(row) });
    return { ok: true, changed: Boolean(row) };
  }
  if (event.job === 'refresh-holidays') {
    const year = Number(dates.cairoToday().slice(0, 4));
    const results = [];
    for (const y of [year, year + 1]) results.push({ year: y, ok: Boolean(await holidays.refreshYear(y, null)) });
    return { ok: true, results };
  }
  logger.warn('JOB_UNKNOWN', { job: event.job });
  return { ok: false };
}

module.exports = { run };
