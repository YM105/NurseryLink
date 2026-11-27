'use strict';
// S2 functions 1 and 2:
//  F1 Announcement workflow: Draft -> Scheduled (publish date in the future) ->
//     Published -> Expired. Moves happen on time through EventBridge Scheduler.
//     Urgent announcements must be confirmed by each parent.
//  F2 Read receipts: parents mark announcements as read or confirm urgent ones;
//     the teacher sees the class read rate and who has not confirmed.
//  Other: keyword search of announcements.
const express = require('express');
const db = require('../lib/db');
const cache = require('../lib/cache');
const logger = require('../lib/logger');
const v = require('../lib/validate');
const { wrap } = require('../lib/web');
const { requireAuth, requireRole, assertClassAccess, parentChildIds } = require('../lib/auth');
const { badRequest, conflict, notFound, forbidden } = require('../lib/errors');
const rules = require('../services/rules');
const scheduler = require('../services/scheduler');

const router = express.Router();
const auth = requireAuth();
const teacher = requireRole('teacher');
const parent = requireRole('parent');
const idParam = v.params({ id: { type: 'uuid', required: true } });
const COLS = `id, class_id AS "classId", title, body, urgent, status, publish_at AS "publishAt", expires_at AS "expiresAt",
  created_by AS "createdBy", created_at AS "createdAt", updated_at AS "updatedAt"`;

// Safety net if a schedule was missed: catch up statuses whose time has passed.
async function catchUp() {
  await db.query("UPDATE announcements SET status='Published', updated_at=now() WHERE status='Scheduled' AND publish_at <= now()");
  await db.query("UPDATE announcements SET status='Expired', updated_at=now() WHERE status='Published' AND expires_at IS NOT NULL AND expires_at <= now()");
}
const dropListCache = (classId) => cache.del(`announcements:${classId}:published`);

async function parentClassIds(userId) {
  const ids = await parentChildIds(userId);
  if (!ids.length) return [];
  const rows = await db.many('SELECT DISTINCT class_id FROM children WHERE id = ANY($1::uuid[])', [ids]);
  return rows.map((r) => r.class_id);
}

// Loads an announcement this user may see; teachers: own class; parents: published, their class.
async function loadVisible(req, id) {
  const a = await db.one(`SELECT ${COLS} FROM announcements WHERE id = $1`, [id]);
  if (!a) throw notFound('Announcement not found.');
  if (req.user.role === 'teacher') {
    if (a.classId !== req.user.classId) {
      await logger.security('AUTHZ_DENIED', req, { reason: 'announcement of another class', announcementId: id });
      throw forbidden('NOT_YOUR_CLASS', 'This announcement belongs to another class.');
    }
  } else {
    const classes = await parentClassIds(req.user.id);
    if (!classes.includes(a.classId)) {
      await logger.security('AUTHZ_DENIED', req, { reason: 'announcement of a class with none of the parent children', announcementId: id });
      throw forbidden('NOT_YOUR_CHILD', 'This announcement is not for your children.');
    }
    if (!['Published', 'Expired'].includes(a.status)) throw notFound('Announcement not found.');
  }
  return a;
}

const textSchema = {
  title: { type: 'string', required: true, min: 3, max: 120 },
  body: { type: 'string', required: true, min: 1, max: 2000 },
  urgent: { type: 'boolean' },
};

router.post('/api/announcements', auth, teacher, v.body({ classId: { type: 'uuid', required: true }, ...textSchema }), wrap(async (req, res) => {
  await assertClassAccess(req, req.body.classId, { teacherOnly: true });
  const a = await db.one(
    `INSERT INTO announcements (class_id, title, body, urgent, status, created_by) VALUES ($1,$2,$3,$4,'Draft',$5) RETURNING ${COLS}`,
    [req.body.classId, req.body.title.trim(), req.body.body, req.body.urgent === true, req.user.id],
  );
  await logger.audit('ANNOUNCEMENT_CREATED', req, { announcementId: a.id });
  res.status(201).json({ announcement: a });
}));

router.put('/api/announcements/:id', auth, teacher, idParam, v.body(textSchema), wrap(async (req, res) => {
  const a = await loadVisible(req, req.params.id);
  if (!rules.canEdit(a.status)) throw conflict('NOT_EDITABLE', 'Only draft or scheduled announcements can be edited.');
  const u = await db.one(
    `UPDATE announcements SET title=$2, body=$3, urgent=$4, updated_at=now() WHERE id=$1 AND status IN ('Draft','Scheduled') RETURNING ${COLS}`,
    [a.id, req.body.title.trim(), req.body.body, req.body.urgent === true],
  );
  if (!u) throw conflict('NOT_EDITABLE', 'Only draft or scheduled announcements can be edited.');
  await logger.audit('ANNOUNCEMENT_EDITED', req, { announcementId: a.id });
  res.json({ announcement: u });
}));

router.post('/api/announcements/:id/schedule', auth, teacher, idParam,
  v.body({ publishAt: { type: 'datetime', required: true }, expiresAt: { type: 'datetime' } }),
  wrap(async (req, res) => {
    const a = await loadVisible(req, req.params.id);
    if (!rules.canSchedule(a.status)) throw conflict('INVALID_TRANSITION', 'Only a draft can be scheduled.');
    const problem = rules.checkScheduleTimes(req.body.publishAt, req.body.expiresAt);
    if (problem) throw badRequest('VALIDATION_FAILED', problem, [{ field: problem.startsWith('publishAt') ? 'publishAt' : 'expiresAt', issue: problem }]);
    await scheduler.create(a.id, 'publish', req.body.publishAt);
    if (req.body.expiresAt) await scheduler.create(a.id, 'expire', req.body.expiresAt);
    const u = await db.one(
      `UPDATE announcements SET status='Scheduled', publish_at=$2, expires_at=$3, updated_at=now() WHERE id=$1 AND status='Draft' RETURNING ${COLS}`,
      [a.id, req.body.publishAt, req.body.expiresAt || null],
    );
    await logger.audit('ANNOUNCEMENT_SCHEDULED', req, { announcementId: a.id, publishAt: req.body.publishAt });
    res.json({ announcement: u });
  }));

router.post('/api/announcements/:id/publish', auth, teacher, idParam, wrap(async (req, res) => {
  const a = await loadVisible(req, req.params.id);
  if (!rules.canPublishNow(a.status)) throw conflict('INVALID_TRANSITION', 'Only a draft or scheduled announcement can be published.');
  await scheduler.remove(a.id, 'publish');
  const u = await db.one(
    `UPDATE announcements SET status='Published', publish_at=now(), updated_at=now() WHERE id=$1 AND status IN ('Draft','Scheduled') RETURNING ${COLS}`, [a.id],
  );
  if (!u) throw conflict('INVALID_TRANSITION', 'This announcement can no longer be published.');
  await dropListCache(a.classId);
  await logger.audit('ANNOUNCEMENT_PUBLISHED', req, { announcementId: a.id });
  res.json({ announcement: u });
}));

router.delete('/api/announcements/:id', auth, teacher, idParam, wrap(async (req, res) => {
  const a = await loadVisible(req, req.params.id);
  if (!rules.canDelete(a.status)) throw conflict('NOT_DELETABLE', 'Only draft or scheduled announcements can be deleted.');
  await scheduler.remove(a.id, 'publish');
  await scheduler.remove(a.id, 'expire');
  await db.query("DELETE FROM announcements WHERE id=$1 AND status IN ('Draft','Scheduled')", [a.id]);
  await logger.audit('ANNOUNCEMENT_DELETED', req, { announcementId: a.id });
  res.status(204).end();
}));

router.get('/api/announcements', auth, v.query({
  classId: { type: 'uuid' },
  status: { type: 'enum', values: ['Draft', 'Scheduled', 'Published', 'Expired'] },
  q: { type: 'string', min: 2, max: 50 },
  page: { type: 'int', min: 1, max: 1000 },
  limit: { type: 'int', min: 1, max: 50 },
}), wrap(async (req, res) => {
  await catchUp();
  const page = Number(req.query.page || 1);
  const limit = Number(req.query.limit || 20);
  let classIds;
  if (req.user.role === 'teacher') {
    classIds = [req.user.classId];
    if (req.query.classId && req.query.classId !== req.user.classId) throw forbidden('NOT_YOUR_CLASS', 'This is not your class.');
  } else {
    classIds = await parentClassIds(req.user.id);
    if (req.query.classId) {
      if (!classIds.includes(req.query.classId)) throw forbidden('NOT_YOUR_CHILD', 'None of your children is in this class.');
      classIds = [req.query.classId];
    }
  }
  if (!classIds.length) return res.json({ items: [], page, limit, total: 0 });

  // Cached: a parent's plain list of published announcements for one class.
  const cacheable = req.user.role === 'parent' && classIds.length === 1 && !req.query.q && !req.query.status && page === 1 && limit === 20;
  if (cacheable) {
    const hit = await cache.get(`announcements:${classIds[0]}:published`);
    if (hit) return res.json(hit);
  }
  const params = [classIds];
  const where = ['class_id = ANY($1::uuid[])'];
  if (req.user.role === 'parent') where.push("status = 'Published'");
  else if (req.query.status) { params.push(req.query.status); where.push(`status = $${params.length}`); }
  if (req.query.q) { params.push(rules.likePattern(req.query.q)); where.push(`(title ILIKE $${params.length} OR body ILIKE $${params.length})`); }
  const total = await db.one(`SELECT COUNT(*)::int AS n FROM announcements WHERE ${where.join(' AND ')}`, params);
  params.push(limit, (page - 1) * limit);
  const items = await db.many(
    `SELECT ${COLS} FROM announcements WHERE ${where.join(' AND ')} ORDER BY COALESCE(publish_at, created_at) DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  if (req.user.role === 'parent' && items.length) {
    const reads = await db.many('SELECT announcement_id, read_at, confirmed_at FROM announcement_reads WHERE parent_id = $1 AND announcement_id = ANY($2::uuid[])', [req.user.id, items.map((i) => i.id)]);
    const m = new Map(reads.map((r) => [r.announcement_id, r]));
    for (const it of items) { const r = m.get(it.id); it.readAt = r ? r.read_at : null; it.confirmedAt = r ? r.confirmed_at : null; }
  }
  const body = { items, page, limit, total: total.n };
  if (cacheable) await cache.set(`announcements:${classIds[0]}:published`, body, 60);
  res.json(body);
}));

router.get('/api/announcements/:id', auth, idParam, wrap(async (req, res) => {
  await catchUp();
  res.json({ announcement: await loadVisible(req, req.params.id) });
}));

// ---------- read receipts ----------
router.post('/api/announcements/:id/read', auth, parent, idParam, wrap(async (req, res) => {
  const a = await loadVisible(req, req.params.id);
  if (a.status !== 'Published') throw conflict('NOT_PUBLISHED', 'Only published announcements can be marked as read.');
  const r = await db.one(
    `INSERT INTO announcement_reads (announcement_id, parent_id) VALUES ($1,$2)
     ON CONFLICT (announcement_id, parent_id) DO UPDATE SET read_at = announcement_reads.read_at
     RETURNING read_at AS "readAt"`, [a.id, req.user.id],
  );
  await dropListCache(a.classId);
  res.json(r);
}));

router.post('/api/announcements/:id/confirm', auth, parent, idParam, wrap(async (req, res) => {
  const a = await loadVisible(req, req.params.id);
  if (a.status !== 'Published') throw conflict('NOT_PUBLISHED', 'Only published announcements can be confirmed.');
  if (!a.urgent) throw conflict('NOT_URGENT', 'Only urgent announcements need confirming.');
  const r = await db.one(
    `INSERT INTO announcement_reads (announcement_id, parent_id, confirmed_at) VALUES ($1,$2,now())
     ON CONFLICT (announcement_id, parent_id) DO UPDATE SET confirmed_at = COALESCE(announcement_reads.confirmed_at, now())
     RETURNING confirmed_at AS "confirmedAt"`, [a.id, req.user.id],
  );
  await dropListCache(a.classId);
  await logger.audit('URGENT_CONFIRMED', req, { announcementId: a.id });
  res.json(r);
}));

router.get('/api/announcements/:id/receipts', auth, teacher, idParam, wrap(async (req, res) => {
  const a = await loadVisible(req, req.params.id);
  const parents = await db.many(
    `SELECT DISTINCT u.id, u.name FROM parent_child pc JOIN children c ON c.id = pc.child_id JOIN users u ON u.id = pc.parent_id
      WHERE c.class_id = $1 ORDER BY u.name`, [a.classId],
  );
  const reads = await db.many('SELECT parent_id, read_at, confirmed_at FROM announcement_reads WHERE announcement_id = $1', [a.id]);
  const s = rules.receiptSummary(parents, reads);
  if (!a.urgent) delete s.notConfirmed;
  res.json({ announcementId: a.id, urgent: a.urgent, ...s });
}));

module.exports = router;
