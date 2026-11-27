'use strict';
// Unit tests for S2 business rules. Run with: npm test (no AWS or database needed).
const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../src/services/rules');

test('announcement workflow transitions', () => {
  assert.equal(rules.canSchedule('Draft'), true);
  assert.equal(rules.canSchedule('Scheduled'), false);
  assert.equal(rules.canPublishNow('Scheduled'), true);
  assert.equal(rules.canPublishNow('Published'), false);
  assert.equal(rules.canEdit('Published'), false);
  assert.equal(rules.canDelete('Expired'), false);
  assert.equal(rules.canExpire('Published'), true);
});

test('schedule times: publish in the future, expiry after publish', () => {
  const now = new Date('2026-12-01T08:00:00Z');
  assert.equal(rules.checkScheduleTimes('2026-12-01T07:00:00Z', null, now), 'publishAt must be in the future');
  assert.equal(rules.checkScheduleTimes('2026-12-02T07:00:00Z', '2026-12-02T06:00:00Z', now), 'expiresAt must be after publishAt');
  assert.equal(rules.checkScheduleTimes('2026-12-02T07:00:00Z', '2026-12-09T07:00:00Z', now), null);
});

test('scheduler at() expression is UTC without milliseconds', () => {
  assert.equal(rules.atExpression('2026-12-05T08:30:00.000Z'), 'at(2026-12-05T08:30:00)');
});

test('closed days: holiday beats closure beats weekly day off', () => {
  const closed = rules.closedDays('2026-12-03', '2026-12-07',
    [{ date: '2026-12-06', name: 'Test Holiday' }], [{ date: '2026-12-07', title: 'Painting day' }]);
  assert.deepEqual(closed.map((c) => [c.date, c.reason]), [
    ['2026-12-04', 'weekly_day_off'], ['2026-12-05', 'weekly_day_off'], ['2026-12-06', 'public_holiday'], ['2026-12-07', 'closure'],
  ]);
});

test('events cannot go on holidays or closed days', () => {
  const hol = [{ date: '2026-12-06', name: 'H' }];
  assert.equal(rules.eventPlacementError('2026-12-06', hol, []).code, 'DATE_IS_HOLIDAY');
  assert.equal(rules.eventPlacementError('2026-12-04', hol, [{ date: '2026-12-04' }]).code, 'DATE_CLOSED');
  assert.equal(rules.eventPlacementError('2026-12-08', hol, []), null);
});

test('receipt summary counts read and confirmed parents', () => {
  const parents = [{ id: 'p1', name: 'A' }, { id: 'p2', name: 'B' }, { id: 'p3', name: 'C' }, { id: 'p4', name: 'D' }];
  const s = rules.receiptSummary(parents, [{ parent_id: 'p1', confirmed_at: 'x' }, { parent_id: 'p2', confirmed_at: null }]);
  assert.equal(s.readRate, 50);
  assert.equal(s.confirmedRate, 25);
  assert.deepEqual(s.notConfirmed.map((p) => p.parentId), ['p2', 'p3', 'p4']);
});

test('Nager.Date items are cleaned', () => {
  const items = rules.cleanHolidays([{ date: '2026-01-07', name: 'Coptic Christmas' }, { date: 'bad', name: 'x' }, { date: '2025-12-25', name: 'Other year' }], 2026);
  assert.deepEqual(items, [{ date: '2026-01-07', name: 'Coptic Christmas' }]);
});

test('keyword search escapes wildcards', () => {
  assert.equal(rules.likePattern('50%_off'), '%50\\%\\_off%');
});
