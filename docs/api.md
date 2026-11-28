# NurseryLink API Contract (v1)

Team 31 · S1 Daily Updates (Martin Matta) · S2 Announcements and Calendar (Youssef Mostafa) · S3 Attendance and Absences (Yahia Hesham)

This file is the agreement between the three services and the frontend. Change it only by pull request, and get the other owners' approval.

---

## 1. General rules (all services)

### Base URL
| Environment | URL |
|---|---|
| Deployed (through Cloudflare → API Gateway) | `https://api.<team-domain>/api` |
| Local development (each Express app on its own port) | S1 `http://localhost:3001/api` · S2 `http://localhost:3002/api` · S3 `http://localhost:3003/api` |

### Format
- Requests and responses are JSON (`Content-Type: application/json`).
- Dates are `YYYY-MM-DD` in Egypt local time (`Africa/Cairo`). Months are `YYYY-MM`.
- Timestamps are ISO 8601 in UTC, for example `2026-12-01T06:45:00Z`.
- All ids are UUIDs.
- Unknown fields in a request body are rejected (400).

### Authentication
- Accounts and tokens are managed by an **Amazon Cognito user pool** owned by S1. Passwords are stored and checked by Cognito; the team never stores a password hash or a signing key.
- Every route except register, login and refresh needs `Authorization: Bearer <access token>`.
- Access tokens are JWTs signed by Cognito with **RS256**, valid for **15 minutes**. Refresh tokens are valid for **7 days**.
- Access token claims used:
  ```json
  { "sub": "user uuid (also users.id)", "cognito:groups": ["parents"] or ["teachers"],
    "token_use": "access", "client_id": "app client id", "iss": "user pool url", "exp": 0 }
  ```
- The **API Gateway Lambda authorizer** checks the signature against the user pool's public keys (JWKS), the issuer, the client id, `token_use` and the expiry. A missing or invalid token returns **401** before any service runs.
- The authorizer passes `userId` and `role` (`parent` or `teacher`, from the group) to the service. A teacher's class is looked up in the `classes` table, not taken from the token. Services use these values, **never** a user id sent in the body or query.

### Request id
- API Gateway adds `X-Request-Id` to every request. Services log it and send it on to any service they call. It is returned in every error.

### Error format (every service, every error)
```json
{
  "error": {
    "code": "ABSENCE_OVERLAP",
    "message": "This child already has an active absence on 2026-12-03.",
    "requestId": "7f1c2e9a-...",
    "details": [ { "field": "startDate", "issue": "must be today or later" } ]
  }
}
```
`details` appears only for validation errors.

### Status codes
| Code | Meaning | Error code(s) |
|---|---|---|
| 200 | OK | |
| 201 | Created | |
| 204 | Deleted, no body | |
| 400 | Invalid input or a broken business limit | `VALIDATION_FAILED`, plus the specific codes listed per endpoint |
| 401 | No token, invalid token, or wrong password | `UNAUTHENTICATED`, `INVALID_CREDENTIALS` |
| 403 | Logged in but not allowed (wrong role, not your child, not your class, bot check failed) | `FORBIDDEN_ROLE`, `NOT_YOUR_CHILD`, `NOT_YOUR_CLASS`, `BOT_CHECK_FAILED` |
| 404 | The record does not exist | `NOT_FOUND` |
| 409 | Conflicts with the current state | Specific codes listed per endpoint |
| 429 | Too many attempts | `RATE_LIMITED`, `ACCOUNT_LOCKED` |
| 503 | A required service is down and there is no fallback | `DEPENDENCY_FAILED` |

**Ownership rule:** if the record does not exist the answer is 404. If it exists but belongs to another family or class the answer is **403**. Changing an id in the URL never returns someone else's data.

### Lists
- Lists accept `?limit=` (default 20, maximum 50) and `?page=` (default 1).
- List responses: `{ "items": [ ... ], "page": 1, "limit": 20, "total": 57 }`.

### Nursery days
- Weekly days off: **Friday and Saturday**.
- A date is closed if it is a weekly day off, an Egyptian public holiday (from Nager.Date), or a Closure event.
- **S2 is the only source of truth.** S1 and S3 always ask S2.

---

## 2. S1 Daily Updates and shared login (owner: Martin Matta)

### 2.1 Authentication and children

#### `POST /api/auth/register`
Public. Creates a **parent** account and links it to a child. S1 checks Turnstile and the child code, then creates the user in Cognito (`AdminCreateUser`, permanent password, group `parents`) and saves the `users` row with the Cognito `sub` as its id. Teachers are created by the nursery's seed script (Cognito group `teachers`), never through the API.

Request:
```json
{ "name": "Mona Adel", "email": "mona@example.com", "phone": "01001234567",
  "password": "at least 10 characters", "childCode": "KX7P2M", "turnstileToken": "..." }
```
| Validates | Fails with |
|---|---|
| Turnstile token checked with Cloudflare `siteverify` | 403 `BOT_CHECK_FAILED` |
| name 2 to 80 chars · valid email · Egyptian mobile (11 digits) | 400 `VALIDATION_FAILED` |
| Password meets the Cognito policy (10 to 128 chars, upper case, lower case, number) | 400 `PASSWORD_POLICY` |
| childCode exists and the child has fewer than 2 linked parents | 400 `CHILD_CODE_INVALID` |
| email not already registered | 409 `EMAIL_TAKEN` |

Success **201**: `{ "user": { "id", "name", "email", "role": "parent" } }`. The password goes only to Cognito.

#### `POST /api/auth/login`
Public.
```json
{ "email": "mona@example.com", "password": "...", "turnstileToken": "..." }
```
| Validates | Fails with |
|---|---|
| Turnstile token | 403 `BOT_CHECK_FAILED` |
| email and password present | 400 `VALIDATION_FAILED` |
| 10 failed logins for this email in 10 minutes | 429 `ACCOUNT_LOCKED` (logged as RATE_LIMITED) |
| email and password match (same message for both, so emails cannot be guessed) | 401 `INVALID_CREDENTIALS` (logged as LOGIN_FAILED) |

S1 signs the user in with Cognito (`AdminInitiateAuth`, flow `ADMIN_USER_PASSWORD_AUTH`).

Success **200**: `{ "accessToken": "...", "refreshToken": "...", "expiresIn": 900, "user": { "id", "name", "role", "classId" } }`

#### `POST /api/auth/refresh`
Public. `{ "refreshToken": "..." }` → **200** `{ "accessToken": "...", "expiresIn": 900 }`
Errors: 400 `VALIDATION_FAILED` · 401 `UNAUTHENTICATED` (expired or revoked refresh token)

#### `POST /api/auth/logout`
Any role. Signs the user out everywhere (`AdminUserGlobalSignOut`), which revokes all refresh tokens. **204**. Access tokens already issued stop working when they expire (at most 15 minutes).

#### `GET /api/auth/me`
Any role. **200**: `{ "id", "name", "email", "role", "classId", "children": [ { "id", "name", "classId" } ] }`

#### `POST /api/children/link`
Parent only. Adds another child to the parent's account.
`{ "childCode": "QW8T4N" }` → **201** `{ "child": { "id", "name", "classId" } }`
Errors: 400 `CHILD_CODE_INVALID` · 403 `FORBIDDEN_ROLE` · 409 `ALREADY_LINKED`

#### `GET /api/children`
Parent: own children. Teacher: children in own class. **200**: list of `{ "id", "name", "dateOfBirth", "classId" }`

### 2.2 Daily updates

Update object:
```json
{ "id": "uuid", "childId": "uuid", "date": "2026-12-01", "status": "Draft | Published",
  "meals": { "breakfast": "all | some | none", "lunch": "all | some | none", "snack": "all | some | none" },
  "nap": { "start": "13:00", "end": "14:30" },
  "activities": [ "painting", "story time" ],
  "mood": "happy | calm | tired | upset",
  "notes": "max 500 chars",
  "publishedAt": null, "updatedAt": "2026-12-01T10:15:00Z" }
```

#### `POST /api/updates`
Teacher only. Creates a **Draft** for today.
| Validates | Fails with |
|---|---|
| All fields match the object above · nap end after nap start · date is today | 400 `VALIDATION_FAILED`, 400 `NAP_END_BEFORE_START` |
| Child is in the teacher's class | 403 `NOT_YOUR_CLASS` |
| Nursery open that day (asks S2) | 409 `NURSERY_CLOSED` |
| Child not reported absent (asks S3) | 409 `CHILD_ABSENT` |
| No other record for this child today | 409 `UPDATE_EXISTS` |

Success **201**: the update object.

#### `PUT /api/updates/{updateId}`
Teacher only, own class. Replaces the update's content.
- Draft: edited freely.
- Published: a **correction**, allowed only until the end of that day. Every correction is saved in the edit history (who, when, what changed).

Errors: 400 `VALIDATION_FAILED` · 403 `NOT_YOUR_CLASS` · 404 · 409 `CORRECTION_WINDOW_CLOSED`

#### `POST /api/updates/{updateId}/publish`
Teacher only. Draft → Published. **200** update object. Errors: 403 · 404 · 409 `ALREADY_PUBLISHED`

#### `POST /api/classes/{classId}/updates/publish`
Teacher only, own class. Publishes all of that day's drafts.
`{ "date": "2026-12-01" }` → **200** `{ "published": 14 }`. Errors: 400 · 403 `NOT_YOUR_CLASS`

#### `DELETE /api/updates/{updateId}`
Teacher only. Drafts only. **204**. Errors: 403 · 404 · 409 `ALREADY_PUBLISHED`

#### `GET /api/updates/{updateId}/edits`
Teacher only, own class. **200**: list of `{ "editedBy", "editedAt", "changes": [ { "field", "from", "to" } ] }`

#### `GET /api/classes/{classId}/updates/missing?date=YYYY-MM-DD`
Teacher only, own class. Calls **S3 expected attendance** and compares it with today's records.
**200**:
```json
{ "date": "2026-12-01", "expected": 18, "recorded": 15, "completion": 83,
  "missing": [ { "childId", "name" } ], "absent": [ { "childId", "name" } ],
  "absenceSource": "S3 | fallback" }
```
If S3 does not answer within 3 seconds, all enrolled children are treated as expected and `absenceSource` is `fallback`.

#### `GET /api/children/{childId}/updates?from=&to=`
Parent: own child, **Published only**. Teacher: own class, all statuses. Maximum range 31 days.
**200**: list of update objects, newest first. Errors: 400 `RANGE_TOO_LONG` · 403 `NOT_YOUR_CHILD` / `NOT_YOUR_CLASS`

#### `GET /api/children/{childId}/updates/summary?week=YYYY-Www`
Parent (own child) or teacher (own class). Calculated from published records.
**200**: `{ "week": "2026-W49", "mealsFinishedPercent": 76, "averageNapMinutes": 82, "moodTrend": [ { "date", "mood" } ] }`

---

## 3. S2 Announcements and Calendar (owner: Youssef Mostafa)

### 3.1 Announcements

Announcement object:
```json
{ "id": "uuid", "classId": "uuid", "title": "3 to 120 chars", "body": "max 2000 chars",
  "urgent": false, "status": "Draft | Scheduled | Published | Expired",
  "publishAt": "2026-12-05T06:00:00Z", "expiresAt": "2026-12-12T06:00:00Z",
  "createdBy": "uuid", "createdAt": "..." }
```
Workflow: **Draft → Scheduled → Published → Expired**. Only the server moves an announcement forward. The move to Published and to Expired happens through **EventBridge Scheduler** at the exact time.

#### `POST /api/announcements`
Teacher only. Creates a Draft. `{ "classId", "title", "body", "urgent" }` → **201**
Errors: 400 `VALIDATION_FAILED` · 403 `NOT_YOUR_CLASS`

#### `PUT /api/announcements/{id}`
Teacher only, own class. Draft or Scheduled only. **200**. Errors: 400 · 403 · 404 · 409 `NOT_EDITABLE`

#### `POST /api/announcements/{id}/schedule`
Teacher only. Draft → Scheduled, and creates the schedule.
`{ "publishAt": "...", "expiresAt": "... (optional)" }`
| Validates | Fails with |
|---|---|
| publishAt in the future · expiresAt after publishAt | 400 `VALIDATION_FAILED` |
| Status is Draft | 409 `INVALID_TRANSITION` |

#### `POST /api/announcements/{id}/publish`
Teacher only. Draft or Scheduled → Published now (removes the pending schedule). **200**. Errors: 403 · 404 · 409 `INVALID_TRANSITION`

#### `DELETE /api/announcements/{id}`
Teacher only. Draft or Scheduled only; also deletes its schedule. **204**. Errors: 403 · 404 · 409 `NOT_DELETABLE`

#### `GET /api/announcements?classId=&status=&q=`
Parent: **Published** announcements for their children's classes only. Teacher: own class, any status.
`q` is a keyword search in title and body (2 to 50 chars). **200**: list.

#### `GET /api/announcements/{id}`
Same visibility as the list. **200**. Errors: 403 · 404

### 3.2 Read receipts

#### `POST /api/announcements/{id}/read`
Parent only, announcement for their child's class, Published only. Repeating it is safe (same result).
**200** `{ "readAt": "..." }`. Errors: 403 `NOT_YOUR_CHILD` · 404 · 409 `NOT_PUBLISHED`
The receipt always uses the parent id from the token, never from the body.

#### `POST /api/announcements/{id}/confirm`
Parent only. Urgent announcements only. **200** `{ "confirmedAt": "..." }`
Errors: 403 · 404 · 409 `NOT_URGENT` · 409 `NOT_PUBLISHED`

#### `GET /api/announcements/{id}/receipts`
Teacher only, own class.
**200**: `{ "parents": 30, "read": 24, "readRate": 80, "confirmed": 21, "notConfirmed": [ { "parentId", "name" } ] }`

### 3.3 Calendar

#### `GET /api/classes/{classId}/calendar?month=YYYY-MM`
Parent (child in that class) or teacher (own class).
**200**:
```json
{ "month": "2026-12",
  "days": [ { "date": "2026-12-04", "open": false, "reason": "weekly_day_off" } ],
  "events": [ { "id", "date", "title", "type": "event | closure" } ],
  "holidays": [ { "date": "2026-12-25", "name": "Christmas Day" } ],
  "holidaySource": "nager | cache" }
```

#### `POST /api/classes/{classId}/events`
Teacher only, own class. `{ "title", "date", "type": "event | closure", "description" }`
| Validates | Fails with |
|---|---|
| Fields valid · date today or later | 400 `VALIDATION_FAILED` |
| Own class | 403 `NOT_YOUR_CLASS` |
| Date is not a public holiday | 409 `DATE_IS_HOLIDAY` |
| Date is not already closed (weekly day off or a closure) | 409 `DATE_CLOSED` |

**201**: event object. A `closure` closes the nursery for that date for the whole system.

#### `DELETE /api/events/{eventId}`
Teacher only, own class. **204**. Errors: 403 · 404

#### `GET /api/classes/{classId}/calendar/closed?from=&to=`  ← used by S1 and S3
Any logged in user linked to that class. Maximum range 62 days.
**200**:
```json
{ "from": "2026-12-01", "to": "2026-12-14",
  "closed": [ { "date": "2026-12-04", "reason": "weekly_day_off | public_holiday | closure", "name": "Friday" } ] }
```

---

## 4. S3 Attendance and Absences (owner: Yahia Hesham)

Absence object:
```json
{ "id": "uuid", "childId": "uuid", "classId": "uuid",
  "startDate": "2026-12-03", "endDate": "2026-12-07",
  "reason": "sick | family | travel | other", "note": "max 500 chars (stored encrypted with KMS)",
  "nurseryDays": 3, "late": false,
  "status": "Reported | Acknowledged | Cancelled",
  "reportedBy": "uuid", "reportedAt": "...", "acknowledgedBy": null, "acknowledgedAt": null,
  "closedDaysSource": "S2 | fallback" }
```

### Function 1: report an absence

#### `POST /api/absences`
Parent only.
```json
{ "childId": "uuid", "startDate": "2026-12-03", "endDate": "2026-12-07",
  "reason": "sick", "note": "Fever since last night" }
```
| Validates | Fails with |
|---|---|
| Fields valid · endDate on or after startDate · reason in the list · note max 500 | 400 `VALIDATION_FAILED` |
| startDate today or later | 400 `START_IN_PAST` |
| Child linked to this parent | 403 `NOT_YOUR_CHILD` |
| Closed days fetched from S2 (fallback: Friday and Saturday only) | |
| At least 1 nursery day in the range | 400 `NO_NURSERY_DAYS` |
| At most 10 nursery days | 400 `TOO_MANY_NURSERY_DAYS` |
| No overlap with a Reported or Acknowledged absence for this child (also enforced by a database EXCLUDE constraint) | 409 `ABSENCE_OVERLAP` |

Success **201**: the absence object. If it starts today and is sent after 08:00 Cairo time, `late` is `true`. An `AbsenceReported` event is published (section 5).

#### `GET /api/absences?childId=&status=&from=&to=`
Parent: own children only. Teacher: own class only. **200**: list.

#### `GET /api/absences/{id}`
Same visibility. **200**. Errors: 403 · 404

### Function 2: status workflow

#### `PATCH /api/absences/{id}/status`
`{ "status": "Acknowledged" }` (teacher of that class) or `{ "status": "Cancelled" }` (the parent, before the start date)
| Rule | Fails with |
|---|---|
| status is Acknowledged or Cancelled | 400 `VALIDATION_FAILED` |
| Parent cannot acknowledge · teacher cannot cancel | 403 `FORBIDDEN_ROLE` |
| Own child or own class | 403 `NOT_YOUR_CHILD` / `NOT_YOUR_CLASS` |
| Only Reported → Acknowledged and Reported → Cancelled are allowed | 409 `INVALID_TRANSITION` |
| Cancel only before startDate | 409 `ABSENCE_STARTED` |

**200**: the absence object. Cancelling publishes an `AbsenceCancelled` event.

### Function 3: expected attendance

#### `GET /api/classes/{classId}/attendance?date=YYYY-MM-DD`  ← used by S1
Teacher only, own class.
**200** (open day):
```json
{ "date": "2026-12-03", "open": true, "enrolled": 20,
  "expected": [ { "childId", "name" } ],
  "absent": [ { "childId", "name", "absenceId", "status": "Reported | Acknowledged" } ] }
```
**200** (closed day): `{ "date": "2026-12-04", "open": false, "reason": "weekly_day_off" }`

#### `GET /api/children/{childId}/absence?date=YYYY-MM-DD`  ← used by S1 before saving an update
Teacher (own class) or parent (own child). **200**: `{ "absent": true, "absenceId": "uuid", "status": "Acknowledged" }` or `{ "absent": false }`

### Other functions

#### `GET /api/children/{childId}/attendance/monthly?month=YYYY-MM`
Parent (own child) or teacher (own class). Attended days are open days not covered by an active absence.
**200**: `{ "month": "2026-12", "openDays": 21, "absentDays": 3, "attendedDays": 18, "rate": 86 }`

#### `GET /api/classes/{classId}/attendance/monthly?month=YYYY-MM`
Teacher only, own class. **200**: list of `{ "childId", "name", "openDays", "attendedDays", "rate" }`

#### `GET /api/classes/{classId}/followups?status=open`
Teacher only, own class. Children with 3 or more nursery days in a row with reason Sick (created by the nightly scheduled job).
**200**: list of `{ "id", "childId", "name", "fromDate", "sickDays", "status": "Open | Done" }`

#### `POST /api/followups/{id}/done`
Teacher only, own class. **200**. Errors: 403 · 404 · 409 `ALREADY_DONE`

#### `GET /api/classes/{classId}/reports/monthly?month=YYYY-MM`
Teacher only, own class. Report created on the 1st of each month by the scheduled job.
**200**: `{ "url": "presigned Amazon S3 link", "expiresIn": 300 }`. Errors: 403 · 404 `REPORT_NOT_READY`

#### `GET /api/classes/{classId}/notifications?unread=true|false`
Teacher only, own class. Notifications created by the Notify Lambda (second subscriber of the absence topic), newest first, at most 50.
**200**: `{ "items": [ { "id", "childId", "absenceId", "message", "createdAt", "readAt" } ] }`. Errors: 403 · 404

#### `PATCH /api/notifications/{id}/read`
Teacher only, own class. **200** `{ "notification": { "id", "readAt" } }`. Errors: 403 `NOT_YOUR_CLASS` · 404

---

## 5. Event contract (S3 → Amazon SNS → two subscribers)

Topic: `nurserylink-attendance-events` (owned by S3, encrypted with S3's KMS key). Subscribers:
1. Queue `nurserylink-updates-absence-events` (owned by S1, raw message delivery, dead letter queue after 3 failed tries). The **queue forwarder** Lambda takes each message and posts it to **S1's internal load balancer** at `POST /internal/absence-events` (internal key required, no API Gateway route), which spreads it across the S1 Lambda instances.
2. **Notify Lambda** (owned by S3): saves a teacher notification for each `AbsenceReported`.

```json
{ "type": "AbsenceReported | AbsenceCancelled",
  "version": 1,
  "eventId": "uuid",
  "occurredAt": "2026-12-01T06:12:00Z",
  "absence": { "id": "uuid", "childId": "uuid", "classId": "uuid",
               "startDate": "2026-12-03", "endDate": "2026-12-07", "status": "Reported" } }
```
- No reason and no note in the event (they stay private in S3).
- S1 validates every message against this shape and ignores anything else.
- S1 handles each `eventId` once only, so a repeated delivery does no harm.
- What S1 does: when a draft already exists for an absent child on an absent date, S1 flags the draft so the teacher sees it.

---

## 6. Calls between services

| Caller → called | Endpoint | Why | If it fails (3 second limit) |
|---|---|---|---|
| S1 → S2 | `GET /classes/{classId}/calendar/closed?from=D&to=D` | Is the nursery open before saving an update | Fallback: Friday and Saturday closed; logged as DEPENDENCY_FAILED |
| S1 → S3 | `GET /children/{childId}/absence?date=D` | Is the child absent before saving an update | Saved as Draft with a warning; checked again before publishing |
| S1 → S3 | `GET /classes/{classId}/attendance?date=D` | Expected children for the checklist | All enrolled children used; `absenceSource: "fallback"` |
| S3 → S2 | `GET /classes/{classId}/calendar/closed?from=&to=` | Count real nursery days in an absence | Fallback: Friday and Saturday closed; `closedDaysSource: "fallback"` |

Every call goes to the **called service's internal load balancer** (never back through API Gateway) with the **original user's token** and the same `X-Request-Id`, so the called service checks the token again and applies its own role and ownership checks.

Scheduled jobs have no user, so S3's nightly sick check and monthly report call S2's closed days endpoint with the **internal key** (`x-internal-key`, stored in Secrets Manager as `nurserylink/internal`). Only `GET /api/classes/{classId}/calendar/closed` (S2) and `POST /internal/absence-events` (S1) accept it; the browser can never reach the load balancers.

---

## 7. External APIs

### Nager.Date (used by S2 only)
- `GET https://date.nager.at/api/v3/PublicHolidays/{year}/EG`
- No key needed. Called once a year by an EventBridge schedule and when the cache for a year is empty.
- 5 second limit. Each item must have a valid `date` and `name`, or it is dropped.
- Saved in `public_holidays`. If the call fails, the saved copy is used (`holidaySource: "cache"`).

Response item used:
```json
{ "date": "2026-01-07", "localName": "...", "name": "Coptic Christmas Day", "countryCode": "EG" }
```

### Cloudflare Turnstile (used by S1 only)
- `POST https://challenges.cloudflare.com/turnstile/v0/siteverify` with form fields `secret`, `response` (the token from the widget), `remoteip`.
- The secret key is stored in **Secrets Manager** (`nurserylink/updates`), never in code.
- `success: false` → 403 `BOT_CHECK_FAILED`.

---

## 8. AWS calls made by the services (AWS SDK, not public routes)

| Service | AWS call | Purpose |
|---|---|---|
| All | Secrets Manager `GetSecretValue` | Own secret: Neon connection string and cache password (S1 also the Turnstile secret) |
| All | ElastiCache `DescribeReplicationGroups` + Valkey commands on its own key prefix | Cache aside (login counters, closed days, expected attendance, ...) |
| S1 | Cognito `AdminCreateUser`, `AdminSetUserPassword`, `AdminAddUserToGroup`, `AdminInitiateAuth`, `AdminUserGlobalSignOut` | Register, login, refresh and logout, on S1's own user pool only |
| S1 | KMS `Encrypt`, `Decrypt` (S1 key) | Daily update notes |
| S1 queue forwarder | SQS (event source mapping) | Absence events, posted to S1's load balancer |
| S2 | Scheduler `CreateSchedule`, `DeleteSchedule` | Publish and expire announcements on time |
| S3 | KMS `Encrypt`, `Decrypt` (S3 key) | The absence note |
| S3 | SNS `Publish` | Absence events |
| S3 | Amazon S3 `PutObject` + presigned `GetObject` | Monthly reports |
| S3 Notify Lambda | (SNS subscriber) | Saves teacher notifications |

---

## 9. Route map for API Gateway

| Path prefix | Service |
|---|---|
| `/api/auth/*`, `/api/children` (list), `/api/children/link`, `/api/updates/*`, `/api/classes/{id}/updates/*`, `/api/children/{id}/updates*` | S1 |
| `/api/announcements/*`, `/api/classes/{id}/calendar*`, `/api/classes/{id}/events`, `/api/events/*` | S2 |
| `/api/absences/*`, `/api/classes/{id}/attendance*`, `/api/children/{id}/absence`, `/api/children/{id}/attendance/*`, `/api/classes/{id}/followups`, `/api/followups/*`, `/api/classes/{id}/reports/*`, `/api/classes/{id}/notifications`, `/api/notifications/*` | S3 |

Only `/api/auth/*` skips the authorizer (register, login and refresh are public; S1 checks the token itself for `me` and `logout`). Every route also has an `OPTIONS` method without the authorizer, answered by the service's CORS middleware. `/internal/*` has no API Gateway route at all.
