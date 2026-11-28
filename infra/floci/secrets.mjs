// Generates the deploy time secrets ONCE and keeps them in .generated/secrets.json
// (ignored by Git). Re-deploys reuse the same values. Nothing here is ever committed.
import fs from 'node:fs';
import crypto from 'node:crypto';

const dir = new URL('./.generated/', import.meta.url);
const file = new URL('secrets.json', dir);
fs.mkdirSync(dir, { recursive: true });

const strong = () => crypto.randomBytes(24).toString('base64url');
// Cognito policy: upper, lower, number, 10+ characters.
const teacherPassword = () => `Nl${crypto.randomBytes(9).toString('base64url').replace(/[-_]/g, 'x')}7a`;

const existing = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const wanted = {
  dbUpdatesPassword: strong, dbCalendarPassword: strong, dbAttendancePassword: strong, dbNotifyPassword: strong,
  cacheDefaultPassword: strong, cacheUpdatesPassword: strong, cacheCalendarPassword: strong, cacheAttendancePassword: strong,
  internalKey: strong, teacherPassword,
};
let changed = false;
for (const [k, make] of Object.entries(wanted)) if (!existing[k]) { existing[k] = make(); changed = true; }
if (changed) fs.writeFileSync(file, JSON.stringify(existing, null, 2), { mode: 0o600 });
console.log(changed ? 'Generated new deploy secrets in infra/floci/.generated/secrets.json' : 'Reusing deploy secrets from infra/floci/.generated/secrets.json');
