#!/usr/bin/env bash
# ============================================================================
# HopKid API — start (or restart) the hopkid_backend container.
# Published on 127.0.0.1:${API_HOST_PORT} only. nginx proxies the API domain to it.
# Secrets come from .env. Non-secret settings come from config.sh.
# ============================================================================
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./_lib.sh
source "${SCRIPT_DIR}/_lib.sh"

require_env_file
# The code falls back to a hard-coded dev JWT secret and to CORS "*" when these are missing,
# so refuse to start without them.
require_env_values DATABASE_URL CRM_DATABASE_URL JWT_SECRET CRM_JWT_SECRET CRM_JWT_REFRESH_SECRET CORS_ORIGIN
# RDS presents a certificate from Amazon's own CA, which Node does not trust by default.
# The database URLs use sslmode=verify-full, so the container must trust this public bundle:
#   https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
RDS_CA_BUNDLE="${DEPLOY_DIR}/certs/rds-global-bundle.pem"
[[ -s "${RDS_CA_BUNDLE}" ]] || die "RDS CA bundle missing: ${RDS_CA_BUNDLE} (see README)"
ensure_network
remove_container "${API_CONTAINER}"

log "Starting ${API_CONTAINER} (mem=${API_MEMORY}, no swap, node heap=${API_NODE_HEAP_MB}m, cpus=${API_CPUS}) on 127.0.0.1:${API_HOST_PORT}"

docker run -d \
  --name "${API_CONTAINER}" \
  --network "${DOCKER_NETWORK}" \
  --restart unless-stopped \
  --memory "${API_MEMORY}" \
  --memory-swap "${API_MEMORY_SWAP}" \
  --memory-reservation "${API_MEMORY_RESERVATION}" \
  --oom-score-adj "${API_OOM_SCORE_ADJ}" \
  --pids-limit "${API_PIDS_LIMIT}" \
  --cpus "${API_CPUS}" \
  --log-driver json-file --log-opt max-size=10m --log-opt max-file=3 \
  --health-cmd "node -e \"require('http').get('http://127.0.0.1:'+process.env.PORT+'${BACKEND_HEALTH_PATH}',r=>process.exit(r.statusCode<500?0:1)).on('error',()=>process.exit(1))\"" \
  --health-interval 30s --health-timeout 5s --health-retries 3 --health-start-period 30s \
  -p "127.0.0.1:${API_HOST_PORT}:${API_CONTAINER_PORT}" \
  --env-file "${ENV_FILE}" \
  -v "${RDS_CA_BUNDLE}:/etc/ssl/rds/global-bundle.pem:ro" \
  -e NODE_EXTRA_CA_CERTS=/etc/ssl/rds/global-bundle.pem \
  -e NODE_ENV="${NODE_ENV}" \
  -e NODE_OPTIONS="--max-old-space-size=${API_NODE_HEAP_MB}" \
  -e PORT="${API_CONTAINER_PORT}" \
  "${API_IMAGE}"

wait_healthy "${API_CONTAINER}" 120
