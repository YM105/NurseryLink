'use strict';
// Amazon EventBridge Scheduler: one schedule per announcement moves it from
// Scheduled to Published at publishAt, and from Published to Expired at expiresAt.
// Schedules live in the "nurserylink-announcements" group; the calendar role can
// only manage schedules in that group, and passes only the calendar scheduler role,
// which can only invoke the S2 Lambda.
const { SchedulerClient, CreateScheduleCommand, DeleteScheduleCommand } = require('@aws-sdk/client-scheduler');
const { awsOptions, env } = require('../lib/config');
const rules = require('./rules');

let client;
const c = () => (client = client || new SchedulerClient(awsOptions()));
const name = (id, action) => `ann-${id}-${action}`;

async function create(announcementId, action, atIso) {
  await c().send(new CreateScheduleCommand({
    Name: name(announcementId, action),
    GroupName: env('SCHEDULE_GROUP'),
    ScheduleExpression: rules.atExpression(atIso),
    ScheduleExpressionTimezone: 'UTC',
    FlexibleTimeWindow: { Mode: 'OFF' },
    ActionAfterCompletion: 'DELETE',
    Target: {
      Arn: env('SELF_FUNCTION_ARN'),
      RoleArn: env('SCHEDULER_ROLE_ARN'),
      Input: JSON.stringify({ job: 'announcement-status', announcementId, action }),
    },
  }));
}

async function remove(announcementId, action) {
  try {
    await c().send(new DeleteScheduleCommand({ Name: name(announcementId, action), GroupName: env('SCHEDULE_GROUP') }));
  } catch (e) {
    if (e.name !== 'ResourceNotFoundException') throw e;
  }
}

module.exports = { create, remove };
