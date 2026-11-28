// Prepares the Neon database: creates the four service roles (with the generated
// passwords), runs schema.sql (tables, constraints, grants), and writes each
// service's own connection string to .generated/db-urls.json (ignored by Git).
// Uses the Neon OWNER connection string from NEON_OWNER_URL in the root .env file.
import fs from 'node:fs';
import pg from 'pg';

const owner = process.env.NEON_OWNER_URL;
if (!owner || owner.includes('YOUR_PASSWORD')) {
  console.error('NEON_OWNER_URL is missing. Copy .env.example to .env and paste your Neon pooled connection string.');
  process.exit(1);
}
const secrets = JSON.parse(fs.readFileSync(new URL('./.generated/secrets.json', import.meta.url), 'utf8'));
const ROLES = {
  updates_svc: secrets.dbUpdatesPassword,
  calendar_svc: secrets.dbCalendarPassword,
  attendance_svc: secrets.dbAttendancePassword,
  attendance_notify: secrets.dbNotifyPassword,
};

// sslmode=verify-full: encrypted AND the server certificate is checked (this is what the
// driver already does for "require"; saying it explicitly also silences its warning).
const strictTls = (url) => { const u = new URL(url); u.searchParams.set('sslmode', 'verify-full'); return u.toString(); };
const client = new pg.Client({ connectionString: strictTls(owner), ssl: { rejectUnauthorized: true } });
await client.connect();
try {
  for (const [role, password] of Object.entries(ROLES)) {
    const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
    const verb = exists.rowCount ? 'ALTER' : 'CREATE';
    await client.query(`${verb} ROLE ${client.escapeIdentifier(role)} WITH LOGIN PASSWORD ${client.escapeLiteral(password)}`);
    console.log(`${verb === 'CREATE' ? 'Created' : 'Updated'} database role ${role}`);
  }
  const schema = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  await client.query(schema);
  console.log('Schema, constraints and grants applied.');
} finally {
  await client.end();
}

const urls = {};
for (const [role, password] of Object.entries(ROLES)) {
  const u = new URL(owner);
  u.username = role;
  u.password = password;
  u.searchParams.set('sslmode', 'verify-full');
  urls[role] = u.toString();
}
fs.writeFileSync(new URL('./.generated/db-urls.json', import.meta.url), JSON.stringify(urls, null, 2), { mode: 0o600 });
console.log('Wrote each service\'s own connection string to infra/floci/.generated/db-urls.json');
