// Writes dist/params.json: the CloudFormation parameters, including the NoEcho
// secret values. deploy.sh deletes the file right after creating the stack.
//   node make-params.mjs <codeVersion>
import fs from 'node:fs';

const version = process.argv[2];
const s = JSON.parse(fs.readFileSync(new URL('./.generated/secrets.json', import.meta.url), 'utf8'));
const urls = JSON.parse(fs.readFileSync(new URL('./.generated/db-urls.json', import.meta.url), 'utf8'));
const turnstileSecret = process.env.TURNSTILE_SECRET_KEY;
if (!turnstileSecret) { console.error('TURNSTILE_SECRET_KEY is missing from .env'); process.exit(1); }
const lbSubnets = process.env.LB_SUBNETS;
if (!lbSubnets || lbSubnets.split(',').length < 2) { console.error('LB_SUBNETS needs two subnet ids (deploy.sh looks them up)'); process.exit(1); }

const params = {
  CodeVersion: version,
  LbSubnets: lbSubnets,
  UpdatesDbUrl: urls.updates_svc,
  CalendarDbUrl: urls.calendar_svc,
  AttendanceDbUrl: urls.attendance_svc,
  NotifyDbUrl: urls.attendance_notify,
  CacheDefaultPassword: s.cacheDefaultPassword,
  CacheUpdatesPassword: s.cacheUpdatesPassword,
  CacheCalendarPassword: s.cacheCalendarPassword,
  CacheAttendancePassword: s.cacheAttendancePassword,
  InternalKey: s.internalKey,
  TurnstileSecret: turnstileSecret,
};
fs.mkdirSync(new URL('./dist/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('./dist/params.json', import.meta.url),
  JSON.stringify(Object.entries(params).map(([ParameterKey, ParameterValue]) => ({ ParameterKey, ParameterValue })), null, 1), { mode: 0o600 });
