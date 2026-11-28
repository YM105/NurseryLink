#!/usr/bin/env bash
# NurseryLink: one command deploy of the whole system on Floci 2.5.0 (stable).
#   Windows: run in Git Bash (comes with Git for Windows) or WSL
#   macOS / Linux: run in a terminal
#   bash infra/floci/deploy.sh
#
# Steps:
#  1. start Floci (docker compose) and pull images   6. CloudFormation template + stack
#  2. generate deploy secrets (once, kept local)     7. ElastiCache for Valkey replication group
#  3. Neon: roles, schema, grants                    8. frontend config + S3 static website
#  4. install and package the Lambda code            9. seed teachers, classes, children
#  5. deploy bucket, deploy role, load balancer subnets   10. print the URLs and demo logins
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
# Windows (Git Bash / MSYS2): hand Windows style paths (C:/...) to docker, node and aws.
if command -v cygpath >/dev/null; then HERE="$(cygpath -m "$HERE")"; ROOT="$(cygpath -m "$ROOT")"; fi
cd "$HERE"

STACK=nurserylink
DEPLOY_BUCKET=nurserylink-deploy
DEPLOY_ROLE=nurserylink-deploy-role
CACHE_ID=nurserylink-cache
CACHE_USER_GROUP=nl-users
export FLOCI_URL="http://localhost:4566"
export AWS_ACCESS_KEY_ID="${AWS_ACCESS_KEY_ID:-test}"
export AWS_SECRET_ACCESS_KEY="${AWS_SECRET_ACCESS_KEY:-test}"
export AWS_DEFAULT_REGION=us-east-1
export AWS_PAGER=""
unset AWS_PROFILE   # always use the Floci test credentials, never a real AWS profile
AWS=(aws --endpoint-url "$FLOCI_URL" --region us-east-1)

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$1"; }
fail() { printf '\n\033[1;31mERROR: %s\033[0m\n' "$1"; exit 1; }
text() { tr -d '\r'; }   # the AWS CLI on Windows ends lines with \r\n

for tool in docker node npm aws; do command -v "$tool" >/dev/null || fail "'$tool' is not installed or not on PATH."; done
[ -f "$ROOT/.env" ] || fail "Missing .env. Copy .env.example to .env and fill it in."
set -a; . "$ROOT/.env"; set +a

# ---------------------------------------------------------------------------------------------
step "1. Starting Floci 2.5.0"
docker info >/dev/null 2>&1 || fail "Docker is not running. Start Docker Desktop and wait for 'Engine running'."
docker compose -f "$HERE/docker-compose.yml" up -d
for i in $(seq 1 60); do
  if "${AWS[@]}" s3 ls >/dev/null 2>&1; then break; fi
  [ "$i" = 60 ] && fail "Floci did not start. Check: docker logs floci"
  sleep 2
done
echo "Floci is up at $FLOCI_URL"
# Pull the images Floci starts for the cache and the Lambdas now, so later steps do not time out.
for image in valkey/valkey:8 public.ecr.aws/lambda/nodejs:22; do
  docker image inspect "$image" >/dev/null 2>&1 || { echo "Pulling $image ..."; docker pull -q "$image" >/dev/null \
    || echo "Could not pull $image now; Floci will pull it when it is first needed."; }
done

# ---------------------------------------------------------------------------------------------
step "2. Deploy secrets"
( cd "$HERE" && npm install --no-audit --no-fund --silent )
node "$HERE/secrets.mjs"

# ---------------------------------------------------------------------------------------------
step "3. Neon database: roles, schema and grants"
node "$HERE/setup-db.mjs"

# ---------------------------------------------------------------------------------------------
step "4. Installing and packaging the Lambda code"
VERSION="$(date +%Y%m%d%H%M%S)"
mkdir -p "$HERE/dist"
for svc in updates calendar attendance; do
  echo "-- $svc"
  ( cd "$ROOT/$svc" && npm install --omit=dev --no-audit --no-fund --silent )
  node "$HERE/zip.mjs" "$ROOT/$svc" "$HERE/dist/$svc-$VERSION.zip"
done

# ---------------------------------------------------------------------------------------------
step "5. Deploy bucket, deploy role and load balancer subnets"
"${AWS[@]}" s3api head-bucket --bucket "$DEPLOY_BUCKET" >/dev/null 2>&1 || "${AWS[@]}" s3 mb "s3://$DEPLOY_BUCKET"
for svc in updates calendar attendance; do
  "${AWS[@]}" s3 cp "dist/$svc-$VERSION.zip" "s3://$DEPLOY_BUCKET/$svc-$VERSION.zip" --only-show-errors
done
if ! "${AWS[@]}" iam get-role --role-name "$DEPLOY_ROLE" >/dev/null 2>&1; then
  "${AWS[@]}" iam create-role --role-name "$DEPLOY_ROLE" \
    --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"cloudformation.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  # Broad rights, but ONLY for CloudFormation to build the stack. The app never uses this role.
  "${AWS[@]}" iam put-role-policy --role-name "$DEPLOY_ROLE" --policy-name nurserylink-deploy \
    --policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"*","Resource":"*"}]}'
  echo "Created $DEPLOY_ROLE (used by CloudFormation only)"
fi
DEPLOY_ROLE_ARN="$("${AWS[@]}" iam get-role --role-name "$DEPLOY_ROLE" --query Role.Arn --output text | text)"

# The internal load balancers need 2 subnets in 2 Availability Zones: use the default VPC's.
VPC_ID="$("${AWS[@]}" ec2 describe-vpcs --query 'Vpcs[?IsDefault].VpcId | [0]' --output text | text)"
if [ -z "$VPC_ID" ] || [ "$VPC_ID" = "None" ]; then
  VPC_ID="$("${AWS[@]}" ec2 create-default-vpc --query Vpc.VpcId --output text | text)"
fi
LB_SUBNETS="$("${AWS[@]}" ec2 describe-subnets --query "Subnets[?VpcId=='$VPC_ID'].[AvailabilityZone,SubnetId]" --output text \
  | text | awk '!seen[$1]++ && n < 2 { print $2; n++ }' | paste -sd, -)"
case "$LB_SUBNETS" in *,*) ;; *) fail "Could not find 2 default VPC subnets in 2 Availability Zones (VPC: $VPC_ID).";; esac
export LB_SUBNETS
echo "Load balancer subnets (default VPC $VPC_ID): $LB_SUBNETS"

# ---------------------------------------------------------------------------------------------
# The cache is created outside the stack (step 7), so it must go before its user group can.
delete_cache() {
  if "${AWS[@]}" elasticache describe-replication-groups --replication-group-id "$CACHE_ID" >/dev/null 2>&1; then
    echo "Removing the cache $CACHE_ID first..."
    "${AWS[@]}" elasticache delete-replication-group --replication-group-id "$CACHE_ID" >/dev/null || true
    for i in $(seq 1 30); do
      "${AWS[@]}" elasticache describe-replication-groups --replication-group-id "$CACHE_ID" >/dev/null 2>&1 || break
      sleep 2
    done
  fi
}

step "6. CloudFormation stack ($STACK)"
node "$HERE/build-template.mjs" "$VERSION" > "$HERE/dist/template.json"
node "$HERE/make-params.mjs" "$VERSION"
trap 'rm -f "$HERE/dist/params.json"' EXIT
STATUS="$("${AWS[@]}" cloudformation describe-stacks --stack-name "$STACK" --query 'Stacks[0].StackStatus' --output text 2>/dev/null | text || true)"
case "$STATUS" in
  ROLLBACK_COMPLETE|ROLLBACK_FAILED|CREATE_FAILED|DELETE_FAILED)
    echo "The last create failed ($STATUS). Removing the failed stack before creating it again..."
    delete_cache
    "${AWS[@]}" cloudformation delete-stack --stack-name "$STACK"
    "${AWS[@]}" cloudformation wait stack-delete-complete --stack-name "$STACK" || true
    STATUS="" ;;
esac
if [ -n "$STATUS" ] && [ "$STATUS" != "None" ]; then
  ACTION=update; WAIT=stack-update-complete
else
  ACTION=create; WAIT=stack-create-complete
fi
UPDATE_OUT="$("${AWS[@]}" cloudformation "$ACTION-stack" --stack-name "$STACK" \
  --template-body "file://dist/template.json" \
  --parameters "file://dist/params.json" \
  --capabilities CAPABILITY_NAMED_IAM \
  --role-arn "$DEPLOY_ROLE_ARN" 2>&1)" || {
  case "$UPDATE_OUT" in
    *"No updates are to be performed"*) echo "The stack is already up to date."; WAIT="" ;;
    *) echo "$UPDATE_OUT"; fail "CloudFormation $ACTION was refused (see above)." ;;
  esac
}
rm -f "$HERE/dist/params.json"
if [ -n "$WAIT" ]; then
  echo "Waiting for the stack ($ACTION)..."
  if ! "${AWS[@]}" cloudformation wait "$WAIT" --stack-name "$STACK"; then
    echo "The stack failed. Failed resources:"
    "${AWS[@]}" cloudformation describe-stack-events --stack-name "$STACK" \
      --query "StackEvents[?contains(ResourceStatus,'FAILED')].[LogicalResourceId,ResourceType,ResourceStatusReason]" --output table || true
    fail "CloudFormation $ACTION failed (see the table above)."
  fi
fi
"${AWS[@]}" cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Outputs" --output json > dist/outputs.json
# (paths are relative to infra/floci so they also work in Git Bash on Windows)
output() { node -e "const o=JSON.parse(require('fs').readFileSync('dist/outputs.json','utf8'));process.stdout.write((o.find(x=>x.OutputKey===process.argv[1])||{}).OutputValue||'')" "$1"; }
echo "Stack ready."

# ---------------------------------------------------------------------------------------------
# Same settings the template would give AWS::ElastiCache::ReplicationGroup: Valkey, one node,
# TLS in transit, encrypted at rest, and the stack's user group (one Valkey user per service).
step "7. Amazon ElastiCache for Valkey ($CACHE_ID)"
if ! "${AWS[@]}" elasticache describe-replication-groups --replication-group-id "$CACHE_ID" >/dev/null 2>&1; then
  "${AWS[@]}" elasticache create-replication-group --cli-read-timeout 300 \
    --replication-group-id "$CACHE_ID" \
    --replication-group-description "NurseryLink cache aside layer" \
    --engine valkey --cache-node-type cache.t4g.micro --num-cache-clusters 1 \
    --no-automatic-failover-enabled --transit-encryption-enabled --at-rest-encryption-enabled \
    --user-group-ids "$CACHE_USER_GROUP" >/dev/null \
  || "${AWS[@]}" elasticache describe-replication-groups --replication-group-id "$CACHE_ID" >/dev/null 2>&1 \
  || fail "Could not create the cache. Check: docker logs floci"
  echo "Created $CACHE_ID"
fi
for i in $(seq 1 60); do
  CACHE_STATUS="$("${AWS[@]}" elasticache describe-replication-groups --replication-group-id "$CACHE_ID" \
    --query 'ReplicationGroups[0].Status' --output text 2>/dev/null | text || true)"
  [ "$CACHE_STATUS" = "available" ] && break
  [ "$i" = 60 ] && fail "The cache did not become available (status: $CACHE_STATUS). Check: docker logs floci"
  sleep 2
done
CACHE_PORT="$("${AWS[@]}" elasticache describe-replication-groups --replication-group-id "$CACHE_ID" \
  --query 'ReplicationGroups[0].NodeGroups[0].PrimaryEndpoint.Port' --output text | text)"
echo "Cache available (TLS, port $CACHE_PORT)"

# ---------------------------------------------------------------------------------------------
step "8. Frontend: config and Amazon S3 static website"
node "$HERE/write-config.mjs" dist/outputs.json
"${AWS[@]}" s3 sync ../../web "s3://$(output WebBucket)" --delete --only-show-errors
# Floci 2.5.0 CloudFormation ignores WebsiteConfiguration, so switch website hosting on here
# (the same index and error document the template declares).
"${AWS[@]}" s3 website "s3://$(output WebBucket)" --index-document index.html --error-document index.html
echo "Website uploaded and hosting switched on."

# ---------------------------------------------------------------------------------------------
step "9. Demo data (teachers, classes, children)"
node "$HERE/seed.mjs" "$(output UserPoolId)"

# ---------------------------------------------------------------------------------------------
step "10. Done"
cat <<EOF

  Website:  http://$(output WebBucket).s3-website-us-east-1.localhost:4566/
  API:      $(output ApiInvokeUrl)

  Demo logins and child codes: infra/floci/.generated/seed-output.txt
  Logs:     aws --endpoint-url $FLOCI_URL --region us-east-1 logs tail /aws/lambda/nurserylink-updates --follow

EOF
