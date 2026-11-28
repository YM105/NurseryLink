# NurseryLink (Team 31)

A nursery web application where teachers post each child's day, share announcements
and a calendar, and parents report absences. Three services work as one system with
one shared login, deployed on **Floci 2.5.0** (the stable release of the local AWS
emulator, run in Docker) with **Neon** serverless PostgreSQL as the database.

| Service | Owner | Folder |
|---|---|---|
| S1 Daily Updates (and the shared login) | Martin Matta | `updates/` |
| S2 Announcements and Calendar (and the frontend) | Youssef Mostafa | `calendar/` |
| S3 Attendance and Absences | Yahia Hesham | `attendance/` |
| Frontend used by all three | shared | `web/` |
| Floci deployment (ready to run) | shared | `infra/floci/` |

The API contract is in [`docs/api.md`](docs/api.md); the architecture diagrams are in `docs/`.

---

## Run the whole system on Floci

### 1. Install (once)
* **Docker Desktop** (Windows: choose WSL 2 during setup)
* **Node.js 22 LTS**
* **AWS CLI v2**
* **Git** (on Windows this also gives you **Git Bash**, which runs the deploy script)
* A free **Neon** account with one project

### 2. Configure (once)
```bash
cp .env.example .env
```
Open `.env` and paste your Neon **pooled** connection string (owner role) into `NEON_OWNER_URL`.
The Turnstile keys in the example are Cloudflare's public test keys, so they work as they are.

### 3. Deploy (one command)
Start Docker Desktop first (wait for **Engine running**), then:
```bash
bash infra/floci/deploy.sh
```
It runs 10 steps: starts Floci 2.5.0, prepares Neon (roles, tables, constraints, grants),
packages the three Lambda bundles, deploys the CloudFormation stack (198 resources), creates
the ElastiCache for Valkey cache, uploads the website and switches on static website hosting,
and seeds the demo teachers, classes and children. The first run takes about 10 to 20 minutes.
At the end it prints:

* the **website**: `http://nurserylink-web.s3-website-us-east-1.localhost:4566/`
* the **API**: `http://localhost:4566/restapis/<apiId>/v1/_user_request_`
* where to find the **teacher logins and child codes**: `infra/floci/.generated/seed-output.txt`

Parents create their own account on the website with one of the child codes.

Running `deploy.sh` again updates everything in place (the secrets and the Neon data stay).

### 4. Remove
```bash
bash infra/floci/destroy.sh          # delete the cache and the stack (Neon data is kept)
bash infra/floci/destroy.sh --all    # also stop Floci and delete its saved data
```
Use `--all` once before deploying if Floci was ever run on this computer with another version.
After `--all` the Cognito user pool starts empty while Neon keeps its data: the next deploy
re-creates the demo teachers and moves their rows to the new Cognito ids automatically
(foreign keys use `ON UPDATE CASCADE`). Parent accounts made before the reset must register again.

### Unit tests (business rules, no AWS needed)
```bash
cd updates && npm test
cd calendar && npm test
cd attendance && npm test
```

---

## How the code maps to the architecture diagrams

| Diagram node | Where it is |
|---|---|
| Amazon S3 static website | `web/` uploaded to bucket `nurserylink-web` |
| Cloudflare Turnstile | widget in `web/index.html` + `web/js/app.js`; checked by `updates/src/services/turnstile.js` |
| API Gateway (REST), routes, request id, security headers | `infra/floci/build-template.mjs` (API section); headers in `src/lib/web.js` |
| Lambda authorizer (S1) | `updates/authorizer.js` (own role, logs only) |
| Amazon Cognito user pool (S1) | template (`UserPool`, groups Parents / Teachers); `updates/src/services/cognito.js` |
| S1 / S2 / S3 Lambda instances | `updates/lambda.js`, `calendar/lambda.js`, `attendance/lambda.js` (the same Express app runs locally with `server.js`) |
| Load balancer per service | template `loadBalancer(...)`: internal ALB + Lambda target group + listener (ports 8081 / 8082 / 8083) |
| Calls between services | `src/services/peers.js` + `src/lib/http.js` (token, request id, 3 s limit, fallback, `DEPENDENCY_FAILED`) |
| Application Auto Scaling | template `liveAlias(...)`: alias `live`, scalable target, target tracking 70%, min 1 max 5 |
| Secrets Manager (one secret per service) | template `*Secret`; read by `src/lib/config.js` |
| AWS KMS (one key per service) | template `*Key`; `src/lib/kms.js` encrypts S1 notes and S3 absence notes |
| ElastiCache for Valkey (one user per service) | template `Cache*` (4 users with key prefix rules, user group `nl-users`); replication group `nurserylink-cache` created by `deploy.sh` step 7; `src/lib/cache.js` (cache aside, never talks to Neon) |
| EventBridge Scheduler | S2: `calendar/src/services/scheduler.js` (one schedule per announcement) and yearly holidays; S3: nightly sick check and monthly report (`attendance/src/jobs.js`) |
| SNS topic → SQS queue → queue forwarder → S1 load balancer → S1 | `attendance/src/services/events.js` → template queue → `updates/forwarder.js` (own role) → `updates/src/routes/internal.js` |
| SNS topic → Notify Lambda | `attendance/notify.js` |
| Amazon S3 reports bucket (link expires in 5 min) | `attendance/src/jobs.js` (writes), `attendance/src/routes/reports.js` (presigned link) |
| CloudWatch logs, metrics, alarms | JSON logs from `src/lib/logger.js` (audit events marked `"audit": true`); metric filters and alarms in the template |
| CloudTrail (audit events) | template `Trail`: records the AWS actions the app causes (report downloads, secret changes) |
| IAM roles (one per identity) + resource policies | template `role(...)`, topic / queue / bucket / key policies |
| Neon PostgreSQL + one database role per service | `infra/floci/schema.sql`, `infra/floci/setup-db.mjs` |
| Nager.Date (S2 only) | `calendar/src/services/holidays.js` |
| CloudFormation, deploy.sh, docker compose (Floci 2.5.0 pinned) | `infra/floci/` |

Each service folder has its own copy of `src/lib/` (config, database, cache, logging,
authentication, validation, errors) so each owner can deploy and change their service alone.

---

## Security in short
* No secret is in the repository. Deploy time secrets are generated into
  `infra/floci/.generated/` (ignored by Git) and passed to CloudFormation as NoEcho
  parameters, which store them in Secrets Manager.
* Every protected route: Cognito token checked by the authorizer **and** again by the
  service; role and ownership checked in the backend (401 / 403); input validated (400).
* Database: parameterised queries only; constraints enforce the rules; each service
  has its own database role.
* Floci's port 4566 is bound to 127.0.0.1; the load balancers are internal only.

## Floci 2.5.0 notes (stable release)
The deployment targets the stable Floci release, pinned in `infra/floci/docker-compose.yml`.
Two settings that this release's CloudFormation does not apply are applied by `deploy.sh`
instead, with exactly the same values, so the running system still matches the diagrams:
1. **ElastiCache replication group**: Floci 2.5.0 CloudFormation cannot create
   `AWS::ElastiCache::ReplicationGroup`. The stack creates the four Valkey users and their user
   group; `deploy.sh` (step 7) then creates `nurserylink-cache` (Valkey, one node, TLS in transit,
   encrypted at rest, user group `nl-users`). The services find it by name and retry every 30 s.
2. **S3 static website hosting**: Floci 2.5.0 CloudFormation ignores `WebsiteConfiguration`, so
   `deploy.sh` (step 8) switches website hosting on with `index.html`.

Known emulator limits (for the report): the reports bucket's TLS only rule is off on Floci
(Floci serves plain HTTP; set `RequireTls=true` on real AWS), and Application Auto Scaling
records the Lambda scaling policy but only scales ECS.

## If the deploy stops
The script prints the step and, for CloudFormation, a table of the failed resources. Common fixes:
1. **`$'\r': command not found`**: the scripts got Windows line endings (usually after a Git clone).
   Run `sed -i 's/\r$//' infra/floci/*.sh` and deploy again.
2. **Docker is not running**: start Docker Desktop and wait for **Engine running**.
3. **Access denied during deploy**: add `FLOCI_IAM_ENFORCEMENT=false` to `.env`, run
   `bash infra/floci/destroy.sh --all`, then deploy again.
4. **`CACHE_UNAVAILABLE` in the logs**: the services keep working from Neon; the cache is used
   again within 30 s once it is reachable.
