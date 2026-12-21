#!/usr/bin/env bash
# ============================================================================
# HopKid API — redeploy ONLY the hopkid_backend container.
# Called by the backend repo's CI. Does not touch the three front ends.
#
# Steps: check .env and the pinned tag -> pull image -> apply pending database
# migrations (migrate.sh; a failure stops here and the live container keeps running)
# -> install the API vhost -> restart the container -> prune.
#
# Usage on the server:  cd /var/www/hopkid && ./backend.sh
# ============================================================================
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./_lib.sh
source "${SCRIPT_DIR}/_lib.sh"

require_env_file
require_env_values DATABASE_URL CRM_DATABASE_URL JWT_SECRET CRM_JWT_SECRET CRM_JWT_REFRESH_SECRET CORS_ORIGIN
require_real_tag "${API_IMAGE_TAG}" "API"

ecr_login
pull_image "${API_IMAGE}"
bash "${SCRIPT_DIR}/migrate.sh"
install_vhost "${API_DOMAIN}"
bash "${SCRIPT_DIR}/start_backend.sh"

log "Pruning dangling images"
docker image prune -f >/dev/null || true

log "Backend deploy complete. Image: ${API_IMAGE}"
docker ps --filter "name=${API_CONTAINER}" --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
