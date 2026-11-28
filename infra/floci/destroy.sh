#!/usr/bin/env bash
# Removes NurseryLink from Floci (the Neon data is kept).
#   bash infra/floci/destroy.sh            delete the cache and the stack
#   bash infra/floci/destroy.sh --all      also stop Floci and delete its saved data
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if command -v cygpath >/dev/null; then HERE="$(cygpath -m "$HERE")"; fi
export AWS_ACCESS_KEY_ID="${AWS_ACCESS_KEY_ID:-test}" AWS_SECRET_ACCESS_KEY="${AWS_SECRET_ACCESS_KEY:-test}" AWS_DEFAULT_REGION=us-east-1 AWS_PAGER=""
unset AWS_PROFILE
AWS=(aws --endpoint-url http://localhost:4566 --region us-east-1)
CACHE_ID=nurserylink-cache

if "${AWS[@]}" s3 ls >/dev/null 2>&1; then
  # 1. the cache (created by deploy.sh, outside the stack) goes first, so its user group can go
  if "${AWS[@]}" elasticache describe-replication-groups --replication-group-id "$CACHE_ID" >/dev/null 2>&1; then
    "${AWS[@]}" elasticache delete-replication-group --replication-group-id "$CACHE_ID" >/dev/null
    for i in $(seq 1 30); do
      "${AWS[@]}" elasticache describe-replication-groups --replication-group-id "$CACHE_ID" >/dev/null 2>&1 || break
      sleep 2
    done
    echo "Cache deleted."
  fi
  # 2. empty the buckets (CloudFormation only deletes empty buckets), then delete the stack
  for b in nurserylink-web nurserylink-reports nurserylink-audit-trail; do
    "${AWS[@]}" s3 rm "s3://$b" --recursive --only-show-errors >/dev/null 2>&1 || true
  done
  if "${AWS[@]}" cloudformation describe-stacks --stack-name nurserylink >/dev/null 2>&1; then
    "${AWS[@]}" cloudformation delete-stack --stack-name nurserylink
    "${AWS[@]}" cloudformation wait stack-delete-complete --stack-name nurserylink && echo "Stack deleted."
  else
    echo "No stack to delete."
  fi
else
  echo "Floci is not running, so there is nothing to delete inside it."
fi

if [ "${1:-}" = "--all" ]; then
  docker compose -f "$HERE/docker-compose.yml" down -v
  echo "Floci stopped and its saved data removed."
fi
