// Seeds the demo data (safe to run again):
//  * each teacher is created in Cognito (group Teachers) and in the users table
//  * each class and its children are created, every child gets a random child code
// Teacher passwords and child codes are written to .generated/seed-output.txt
// (ignored by Git) and printed at the end of the deploy.
//   node seed.mjs <userPoolId>
import fs from 'node:fs';
import crypto from 'node:crypto';
import pg from 'pg';
import {
  CognitoIdentityProviderClient, AdminCreateUserCommand, AdminSetUserPasswordCommand,
  AdminAddUserToGroupCommand, AdminGetUserCommand,
} from '@aws-sdk/client-cognito-identity-provider';

const userPoolId = process.argv[2];
if (!userPoolId) { console.error('usage: node seed.mjs <userPoolId>'); process.exit(1); }
const secrets = JSON.parse(fs.readFileSync(new URL('./.generated/secrets.json', import.meta.url), 'utf8'));
const data = JSON.parse(fs.readFileSync(new URL('./seed-data.json', import.meta.url), 'utf8'));
const cognito = new CognitoIdentityProviderClient({ region: 'us-east-1', endpoint: process.env.FLOCI_URL || 'http://localhost:4566' });
const ownerUrl = new URL(process.env.NEON_OWNER_URL);
ownerUrl.searchParams.set('sslmode', 'verify-full'); // encrypted and certificate checked
const db = new pg.Client({ connectionString: ownerUrl.toString(), ssl: { rejectUnauthorized: true } });

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from(crypto.randomBytes(6), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');

async function ensureTeacher(t) {
  let sub;
  try {
    const out = await cognito.send(new AdminCreateUserCommand({
      UserPoolId: userPoolId, Username: t.email, MessageAction: 'SUPPRESS',
      UserAttributes: [{ Name: 'email', Value: t.email }, { Name: 'email_verified', Value: 'true' }, { Name: 'name', Value: t.name }],
    }));
    sub = out.User.Attributes.find((a) => a.Name === 'sub')?.Value;
  } catch (e) {
    if (e.name !== 'UsernameExistsException') throw e;
    const out = await cognito.send(new AdminGetUserCommand({ UserPoolId: userPoolId, Username: t.email }));
    sub = out.UserAttributes.find((a) => a.Name === 'sub')?.Value;
  }
  await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: userPoolId, Username: t.email, Password: secrets.teacherPassword, Permanent: true }));
  await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: userPoolId, Username: t.email, GroupName: 'Teachers' }));
  await db.query(
    `INSERT INTO users (id, email, name, phone, role) VALUES ($1,$2,$3,$4,'teacher')
     ON CONFLICT (email) DO UPDATE SET id = EXCLUDED.id, name = EXCLUDED.name`, [sub, t.email.toLowerCase(), t.name, t.phone],
  );
  return sub;
}

await db.connect();
const lines = ['NurseryLink demo accounts (keep private, do not commit)', ''];
try {
  for (const c of data.classes) {
    const teacherId = await ensureTeacher(c.teacher);
    const cls = await db.query(
      `INSERT INTO classes (name, teacher_id) VALUES ($1,$2) ON CONFLICT (name) DO UPDATE SET teacher_id = EXCLUDED.teacher_id RETURNING id`,
      [c.name, teacherId],
    );
    const classId = cls.rows[0].id;
    lines.push(`Class ${c.name}: teacher login ${c.teacher.email} / ${secrets.teacherPassword}`);
    for (const child of c.children) {
      let row = (await db.query('SELECT child_code FROM children WHERE class_id = $1 AND name = $2', [classId, child.name])).rows[0];
      if (!row) {
        row = (await db.query(
          'INSERT INTO children (name, date_of_birth, class_id, child_code) VALUES ($1,$2,$3,$4) RETURNING child_code',
          [child.name, child.dateOfBirth, classId, newCode()],
        )).rows[0];
      }
      lines.push(`   child ${child.name.padEnd(16)} code ${row.child_code}`);
    }
    lines.push('');
  }
} finally {
  await db.end();
}
lines.push('Parents register in the app with one of the child codes above.');
fs.writeFileSync(new URL('./.generated/seed-output.txt', import.meta.url), `${lines.join('\n')}\n`, { mode: 0o600 });
console.log(lines.join('\n'));
